//! Bounded preparation of an isolated theme stylesheet.
//!
//! The renderer's enforced CSP (`default-src 'none'`, blob-only images and fonts, no connect)
//! remains the resource barrier. This pass validates only static `url()`/`@import` references,
//! rule shape and parser complexity before a stylesheet can be mounted, and rewrites declared
//! asset URLs to host-substitutable placeholders.
//!
//! CSS variables and `image-set()` strings can still synthesize resource URLs at runtime, so this
//! is not a complete dynamic-URL sandbox; the CSP does that job.
use std::collections::{HashMap, HashSet};
use crate::archive_container::portable_path;

use cssparser::{ParseError, ParseErrorKind, Parser, ParserInput, Token};
use lightningcss::dependencies::{Dependency, DependencyOptions};
use lightningcss::rules::CssRule;
use lightningcss::stylesheet::{ParserOptions, PrinterOptions, StyleSheet};
use lightningcss::visitor::{Visit, VisitTypes, Visitor};
use serde::Serialize;

const INPUT_BYTES: usize = 128 * 1024;
const OUTPUT_BYTES: usize = 512 * 1024;
const MAX_DEPTH: u32 = 32;
const MAX_TOKENS: usize = 32_768;
const MAX_RULES: usize = 1024;
const MAX_DEPENDENCIES: usize = 256;

const INVALID_BYTES: &str = "Stylesheet must be UTF-8 without a byte-order mark or NUL byte.";
const TOO_LARGE_INPUT: &str = "Stylesheet exceeds the 128 KiB limit.";
const TOO_DEEP: &str = "Stylesheet nesting exceeds 32 levels.";
const TOO_COMPLEX: &str = "Stylesheet exceeds the token limit.";
const INVALID_CSS: &str = "Stylesheet is not valid CSS.";
const IMPORTED: &str = "Stylesheet @import rules are not supported.";
const UNKNOWN_RULE: &str = "Stylesheet contains an unsupported at-rule.";
const TOO_MANY_RULES: &str = "Stylesheet exceeds the rule limit.";
const UNDECLARED_ASSET: &str = "Stylesheet resources must be declared portable asset paths.";
const TOO_MANY_ASSETS: &str = "Stylesheet exceeds the asset reference limit.";
const PLACEHOLDER_CONFLICT: &str = "Stylesheet asset placeholders conflict.";
const TOO_LARGE_OUTPUT: &str = "Prepared stylesheet exceeds the 512 KiB limit.";

/// A prepared stylesheet and the exact asset paths its generated placeholders stand for.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedStylesheet {
    pub css: String,
    pub urls: Vec<StylesheetUrl>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StylesheetUrl {
    pub placeholder: String,
    pub path: String,
}

/// Converts bounded theme CSS into host-substitutable CSS.
///
/// `assets` holds the container caller's already-validated declared asset paths. A URL must match
/// one exactly; no normalization, query stripping, or path resolution is performed.
pub fn prepare_stylesheet(
    bytes: &[u8],
    assets: &HashSet<String>,
) -> Result<PreparedStylesheet, &'static str> {
    if bytes.len() > INPUT_BYTES {
        return Err(TOO_LARGE_INPUT);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) || bytes.contains(&0) {
        return Err(INVALID_BYTES);
    }
    let code = std::str::from_utf8(bytes).map_err(|_| INVALID_BYTES)?;

    // CSS escapes, nesting and huge token streams are bounded before the AST parser allocates.
    let mut input = ParserInput::new(code);
    let mut parser = Parser::new(&mut input);
    let mut tokens = 0usize;
    prepass(&mut parser, 0, &mut tokens)?;

    let mut stylesheet = StyleSheet::parse(
        code,
        ParserOptions {
            filename: "theme.css".into(),
            error_recovery: false,
            ..Default::default()
        },
    )
    .map_err(|_| INVALID_CSS)?;

    let mut policy = Policy { rules: 0 };
    stylesheet.visit(&mut policy)?;

    let result = stylesheet
        .to_css(PrinterOptions {
            analyze_dependencies: Some(DependencyOptions::default()),
            ..Default::default()
        })
        .map_err(|_| INVALID_CSS)?;
    if result.code.len() > OUTPUT_BYTES {
        return Err(TOO_LARGE_OUTPUT);
    }

    let mut seen: HashMap<String, String> = HashMap::new();
    let mut urls = Vec::new();
    for dependency in result.dependencies.unwrap_or_default() {
        let dependency = match dependency {
            Dependency::Import(_) => return Err(IMPORTED),
            Dependency::Url(url) => url,
        };
        if portable_path(&dependency.url, false).is_err() || !assets.contains(dependency.url.as_str()) {
            return Err(UNDECLARED_ASSET);
        }
        if let Some(existing) = seen.get(&dependency.placeholder) {
            if existing != &dependency.url {
                return Err(PLACEHOLDER_CONFLICT);
            }
            continue;
        }
        if seen.len() >= MAX_DEPENDENCIES {
            return Err(TOO_MANY_ASSETS);
        }
        seen.insert(dependency.placeholder.clone(), dependency.url.clone());
        urls.push(StylesheetUrl {
            placeholder: dependency.placeholder,
            path: dependency.url,
        });
    }

    Ok(PreparedStylesheet { css: result.code, urls })
}

/// Counts every token and recursively enters blocks, so nesting cannot exhaust the stack later.
fn prepass<'i>(
    parser: &mut Parser<'i, '_>,
    depth: u32,
    tokens: &mut usize,
) -> Result<(), &'static str> {
    while let Ok(token) = parser.next_including_whitespace_and_comments() {
        *tokens += 1;
        if *tokens > MAX_TOKENS {
            return Err(TOO_COMPLEX);
        }
        let nested = matches!(
            token,
            Token::CurlyBracketBlock
                | Token::SquareBracketBlock
                | Token::ParenthesisBlock
                | Token::Function(_)
        );
        if nested {
            if depth >= MAX_DEPTH {
                return Err(TOO_DEEP);
            }
            let result = parser.parse_nested_block(|nested| {
                prepass(nested, depth + 1, tokens).map_err(|message| ParseError {
                    kind: ParseErrorKind::Custom(message),
                    location: nested.current_source_location(),
                })
            });
            match result {
                Ok(()) => {}
                Err(error) => {
                    return Err(match error.kind {
                        ParseErrorKind::Custom(message) => message,
                        _ => INVALID_CSS,
                    })
                }
            }
        }
    }
    Ok(())
}

struct Policy {
    rules: usize,
}

impl<'i> Visitor<'i> for Policy {
    type Error = &'static str;

    fn visit_types(&self) -> VisitTypes {
        VisitTypes::RULES
    }

    fn visit_rule(&mut self, rule: &mut CssRule<'i>) -> Result<(), Self::Error> {
        self.rules += 1;
        if self.rules > MAX_RULES {
            return Err(TOO_MANY_RULES);
        }
        match rule {
            CssRule::Import(_) => return Err(IMPORTED),
            CssRule::Unknown(_) => return Err(UNKNOWN_RULE),
            _ => {}
        }
        rule.visit_children(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assets(paths: &[&str]) -> HashSet<String> {
        paths.iter().map(|path| (*path).to_string()).collect()
    }

    fn prepare(css: &str, paths: &[&str]) -> Result<PreparedStylesheet, &'static str> {
        prepare_stylesheet(css.as_bytes(), &assets(paths))
    }

    fn assert_rejected(css: &str, paths: &[&str], expected: &'static str) {
        assert_eq!(prepare(css, paths).unwrap_err(), expected, "css: {css}");
    }

    #[test]
    fn accepts_bounded_layout_typography_and_presentation() {
        let css = r#"
            @font-face {
                font-family: "Theme";
                src: url("fonts/theme.woff2") format("woff2");
                font-weight: 400 700;
            }
            :root { --accent: #3158ff; }
            .deck {
                display: grid;
                color: var(--accent);
                background: linear-gradient(180deg, #101a38, #000);
            }
            .deck .tile { border-radius: 12px; }
            .deck .tile:hover { transform: scale(1.02); }
            .deck .tile {
                & .label { font: 600 1rem/1.2 "Theme", sans-serif; }
            }
            @media (min-width: 40rem) { .deck { gap: 1rem; } }
            @supports (display: grid) { .deck { place-items: center; } }
            @layer base { .deck { outline: 0; } }
            @container (min-width: 20rem) { .deck { padding: 1rem; } }
            @keyframes pulse { from { opacity: 0; } to { opacity: 1; } }
        "#;
        let prepared = prepare(css, &["fonts/theme.woff2"]).unwrap();
        assert_eq!(prepared.urls.len(), 1);
        assert_eq!(prepared.urls[0].path, "fonts/theme.woff2");
        assert!(prepared.css.contains(&prepared.urls[0].placeholder));
        assert!(!prepared.css.contains("fonts/theme.woff2"));
    }

    #[test]
    fn accepts_declared_image_set_and_dedupes_repeated_assets() {
        let css = r#"
            .a { background: url("images/a.png"); }
            .b { background: image-set("images/a.png" 1x, "images/b.png" 2x); }
        "#;
        let prepared = prepare(css, &["images/a.png", "images/b.png"]).unwrap();
        assert_eq!(prepared.urls.len(), 2);
        let a = prepared.urls.iter().find(|u| u.path == "images/a.png").unwrap();
        assert_eq!(prepared.css.matches(&a.placeholder).count(), 2);
        assert!(prepared.urls.iter().any(|u| u.path == "images/b.png"));
        assert!(!prepared.css.contains(".png"));
    }

    #[test]
    fn rejects_undeclared_and_external_urls_including_escapes_and_image_set() {
        let cases = [
            r#"a { background: url("images/missing.png"); }"#,
            r#"a { background: url(https://evil.example/x.png); }"#,
            r#"a { background: url(data:image/png;base64,AAAA); }"#,
            r#"a { background: url(blob:https://evil.example/x); }"#,
            r#"a { background: url(/images/a.png); }"#,
            r#"a { background: url(//evil.example/x.png); }"#,
            r#"a { background: url("../images/a.png"); }"#,
            r#"a { background: url("images/a.png?v=1"); }"#,
            r#"a { background: url("images/a.png#frag"); }"#,
            r#"a { background: url(\68 ttps://evil.example/x.png); }"#,
            r#"a { background-image: image-set("https://evil.example/x.png" 1x); }"#,
        ];
        for css in cases {
            assert_rejected(css, &["images/a.png"], UNDECLARED_ASSET);
        }
    }

    #[test]
    fn declarations_cannot_authorize_nonportable_resource_urls() {
        for path in ["https://evil.example/x.png", "data:image/png,a", "blob:x", "../a.png", "/a.png", "a.png?x=1", "CON.png"] {
            let css = format!(r#"a {{ background: url("{path}"); }}"#);
            assert_rejected(&css, &[path], UNDECLARED_ASSET);
        }
    }

    #[test]
    fn rejects_imports_and_unknown_at_rules_at_any_depth() {
        let cases = [
            (r#"@import "other.css";"#, IMPORTED),
            (r#"@import url(other.css);"#, IMPORTED),
            (r#"@media screen { @import "other.css"; }"#, UNKNOWN_RULE),
            (r#"@layer x { @import "other.css"; }"#, UNKNOWN_RULE),
            (r#"@\69 mport "other.css";"#, IMPORTED),
            (r#"@mystery foo { a { color: red; } }"#, UNKNOWN_RULE),
            (r#"@media screen { @mystery foo { a { color: red; } } }"#, UNKNOWN_RULE),
        ];
        for (css, expected) in cases {
            assert_rejected(css, &[], expected);
        }
    }

    #[test]
    fn rejects_malformed_bom_utf8_nul_and_oversize_input() {
        assert_rejected("a,,b { color: red; }", &[], INVALID_CSS);
        assert_eq!(
            prepare_stylesheet(b"\xEF\xBB\xBFa{}", &assets(&[])).unwrap_err(),
            INVALID_BYTES
        );
        assert_eq!(
            prepare_stylesheet(b"a{\xFF}", &assets(&[])).unwrap_err(),
            INVALID_BYTES
        );
        assert_eq!(
            prepare_stylesheet(b"a{content:'\0'}", &assets(&[])).unwrap_err(),
            INVALID_BYTES
        );
        let oversized = vec![b' '; INPUT_BYTES + 1];
        assert_eq!(
            prepare_stylesheet(&oversized, &assets(&[])).unwrap_err(),
            TOO_LARGE_INPUT
        );
    }

    #[test]
    fn bounds_depth_tokens_and_rules() {
        let deep = format!("{}.a{{color:red}}{}", "@media all{".repeat(33), "}".repeat(33));
        assert_rejected(&deep, &[], TOO_DEEP);

        let tokens = format!("a{{{} }}", "--x:1;".repeat(11_000));
        assert_rejected(&tokens, &[], TOO_COMPLEX);

        let allowed = ".a{color:red}\n".repeat(MAX_RULES);
        assert!(prepare(&allowed, &[]).is_ok());
        let too_many = ".a{color:red}\n".repeat(MAX_RULES + 1);
        assert_rejected(&too_many, &[], TOO_MANY_RULES);
        let nested = format!("@media all{{{}}}", ".a{color:red}\n".repeat(MAX_RULES));
        assert_rejected(&nested, &[], TOO_MANY_RULES);
    }

    #[test]
    fn keeps_plain_url_text_without_making_it_a_dependency() {
        let css = r#"
            a::after { content: "url(https://evil.example/x.png)"; }
            b { background-image: none; }
            /* url(data:image/png;base64,AAAA) */
        "#;
        let prepared = prepare(css, &[]).unwrap();
        assert!(prepared.urls.is_empty());
        assert!(prepared.css.contains("url(https://evil.example/x.png)"));
    }

    #[test]
    fn bounds_asset_reference_count() {
        let mut css = String::new();
        let mut paths = Vec::new();
        for index in 0..=MAX_DEPENDENCIES {
            let path = format!("images/{index}.png");
            css.push_str(&format!(".a{index}{{background:url(\"{path}\")}}\n"));
            paths.push(path);
        }
        let path_refs: Vec<&str> = paths.iter().map(String::as_str).collect();
        assert_rejected(&css, &path_refs, TOO_MANY_ASSETS);
    }
}
