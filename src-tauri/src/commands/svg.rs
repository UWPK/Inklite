//! Restrict SVG images to inert, self-contained drawing primitives.
use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};

pub const LIMIT: u64 = 2 * 1024 * 1024;
const MAX_ELEMENTS: usize = 10_000;
const MAX_DEPTH: usize = 64;

fn fragment(value: &str) -> bool {
    value.strip_prefix('#').is_some_and(|s| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.:".contains(&b))
    })
}
fn valid_value(name: &str, value: &str) -> bool {
    if name == "xmlns" {
        return value == "http://www.w3.org/2000/svg";
    }
    if name == "xmlns:xlink" {
        return value == "http://www.w3.org/1999/xlink";
    }
    if name == "href" || name == "xlink:href" {
        return fragment(value.trim());
    }
    let lower = value.to_ascii_lowercase();
    if lower.contains("url") {
        let trimmed = value.trim();
        return trimmed.starts_with("url(")
            && trimmed.ends_with(')')
            && fragment(
                trimmed[4..trimmed.len() - 1]
                    .trim()
                    .trim_matches(['"', '\'']),
            );
    }
    !lower.contains("javascript:")
        && !lower.contains("http:")
        && !lower.contains("https:")
        && !lower.contains("data:")
        && !value.contains('\\')
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}
fn safe_declarations(input: &str) -> bool {
    if input.contains(['\\', '@', '{', '}', '<', '>'])
        || input.contains("/*")
        || input.contains("*/")
    {
        return false;
    }
    let mut count = 0;
    for declaration in input.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        count += 1;
        if count > 128 {
            return false;
        }
        let Some((name, value)) = declaration.split_once(':') else {
            return false;
        };
        let name = name.trim();
        let value = value.trim();
        if !matches!(
            name,
            "fill"
                | "fill-rule"
                | "fill-opacity"
                | "stroke"
                | "stroke-width"
                | "stroke-linecap"
                | "stroke-linejoin"
                | "stroke-miterlimit"
                | "stroke-dasharray"
                | "stroke-dashoffset"
                | "stroke-opacity"
                | "opacity"
                | "color"
                | "font"
                | "font-family"
                | "font-size"
                | "font-style"
                | "font-weight"
                | "font-variant"
                | "text-anchor"
                | "dominant-baseline"
                | "letter-spacing"
                | "word-spacing"
                | "clip-path"
                | "clip-rule"
                | "mask"
                | "filter"
                | "stop-color"
                | "stop-opacity"
                | "flood-color"
                | "flood-opacity"
                | "color-interpolation-filters"
                | "display"
                | "visibility"
                | "paint-order"
                | "vector-effect"
                | "shape-rendering"
                | "text-rendering"
        ) || value.is_empty()
            || !valid_value(name, value)
        {
            return false;
        }
        let lower = value.to_ascii_lowercase();
        if lower.contains("expression")
            || lower.contains("javascript")
            || lower.contains("behavior")
            || lower.contains("-moz-binding")
        {
            return false;
        }
        if value.contains('(') && !lower.starts_with("url(") {
            let Some((function, args)) = value.split_once('(') else {
                return false;
            };
            if !matches!(
                function.trim().to_ascii_lowercase().as_str(),
                "rgb" | "rgba" | "hsl" | "hsla"
            ) || !args.ends_with(')')
                || !args[..args.len() - 1]
                    .chars()
                    .all(|c| c.is_ascii_digit() || c.is_ascii_whitespace() || ".,%+-/".contains(c))
            {
                return false;
            }
        }
    }
    true
}
fn safe_stylesheet(css: &str) -> bool {
    if css.len() > 128 * 1024
        || css.contains(['\\', '@', '<', '>'])
        || css.contains("/*")
        || css.contains("*/")
    {
        return false;
    }
    let mut rest = css.trim();
    let mut rules = 0;
    while !rest.is_empty() {
        rules += 1;
        if rules > 256 {
            return false;
        }
        let Some((selector, body)) = rest.split_once('{') else {
            return false;
        };
        if selector.trim().is_empty()
            || !selector.chars().all(|c| {
                c.is_ascii_alphanumeric() || c.is_ascii_whitespace() || "#._,:+~*-".contains(c)
            })
        {
            return false;
        }
        let Some((declarations, next)) = body.split_once('}') else {
            return false;
        };
        if !safe_declarations(declarations) {
            return false;
        }
        rest = next.trim();
    }
    true
}
fn dimension(value: &str) -> Result<Option<f64>, String> {
    let value = value.trim();
    if let Some(percent) = value.strip_suffix('%') {
        let n = percent.trim().parse::<f64>().map_err(|_| "SVG 尺寸无效")?;
        if !n.is_finite() || n <= 0.0 || n > 100.0 {
            return Err("SVG 尺寸超出限制".into());
        }
        return Ok(None);
    }
    let (number, factor) = if let Some(v) = value.strip_suffix("px") {
        (v, 1.0)
    } else if let Some(v) = value.strip_suffix("pt") {
        (v, 96.0 / 72.0)
    } else if let Some(v) = value.strip_suffix("pc") {
        (v, 16.0)
    } else if let Some(v) = value.strip_suffix("mm") {
        (v, 96.0 / 25.4)
    } else if let Some(v) = value.strip_suffix("cm") {
        (v, 96.0 / 2.54)
    } else if let Some(v) = value.strip_suffix("in") {
        (v, 96.0)
    } else {
        (value, 1.0)
    };
    let n = number.trim().parse::<f64>().map_err(|_| "SVG 尺寸无效")? * factor;
    if !n.is_finite() || n <= 0.0 || n > 16384.0 {
        return Err("SVG 尺寸超出限制".into());
    }
    Ok(Some(n))
}
fn validate_element(
    element: &BytesStart<'_>,
    decoder: quick_xml::encoding::Decoder,
    root: bool,
) -> Result<(), String> {
    let name = element.name();
    let name = std::str::from_utf8(name.as_ref()).map_err(|e| e.to_string())?;
    let allowed = matches!(
        name,
        "svg"
            | "g"
            | "defs"
            | "symbol"
            | "use"
            | "path"
            | "rect"
            | "circle"
            | "ellipse"
            | "line"
            | "polyline"
            | "polygon"
            | "text"
            | "tspan"
            | "title"
            | "desc"
            | "linearGradient"
            | "radialGradient"
            | "stop"
            | "clipPath"
            | "mask"
            | "pattern"
            | "marker"
            | "style"
            | "filter"
            | "feDropShadow"
            | "feMorphology"
            | "feGaussianBlur"
            | "feOffset"
            | "feColorMatrix"
            | "feBlend"
            | "feComposite"
            | "feFlood"
            | "feMerge"
            | "feMergeNode"
            | "feComponentTransfer"
            | "feFuncR"
            | "feFuncG"
            | "feFuncB"
            | "feFuncA"
    );
    if !allowed || (root && name != "svg") {
        return Err(format!("SVG 包含不支持的元素：{name}"));
    }
    let mut count = 0;
    let mut dimensions = [None, None];
    for attr in element.attributes().with_checks(true) {
        count += 1;
        if count > 128 {
            return Err("SVG 属性过多".into());
        }
        let attr = attr.map_err(|e| e.to_string())?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|e| e.to_string())?;
        let allowed = matches!(
            key,
            "xmlns"
                | "xmlns:xlink"
                | "id"
                | "class"
                | "style"
                | "type"
                | "filter"
                | "filterUnits"
                | "maskUnits"
                | "maskContentUnits"
                | "clipPathUnits"
                | "radius"
                | "xml:space"
                | "letter-spacing"
                | "word-spacing"
                | "primitiveUnits"
                | "color-interpolation-filters"
                | "in"
                | "in2"
                | "result"
                | "stdDeviation"
                | "operator"
                | "mode"
                | "values"
                | "slope"
                | "intercept"
                | "amplitude"
                | "exponent"
                | "tableValues"
                | "flood-color"
                | "flood-opacity"
                | "k1"
                | "k2"
                | "k3"
                | "k4"
                | "vector-effect"
                | "paint-order"
                | "shape-rendering"
                | "text-rendering"
                | "viewBox"
                | "version"
                | "width"
                | "height"
                | "x"
                | "y"
                | "x1"
                | "x2"
                | "y1"
                | "y2"
                | "cx"
                | "cy"
                | "r"
                | "rx"
                | "ry"
                | "d"
                | "points"
                | "transform"
                | "fill"
                | "fill-rule"
                | "fill-opacity"
                | "stroke"
                | "stroke-width"
                | "stroke-linecap"
                | "stroke-linejoin"
                | "stroke-miterlimit"
                | "stroke-dasharray"
                | "stroke-dashoffset"
                | "stroke-opacity"
                | "opacity"
                | "clip-path"
                | "clip-rule"
                | "mask"
                | "gradientUnits"
                | "gradientTransform"
                | "spreadMethod"
                | "offset"
                | "stop-color"
                | "stop-opacity"
                | "patternUnits"
                | "patternContentUnits"
                | "patternTransform"
                | "preserveAspectRatio"
                | "markerWidth"
                | "markerHeight"
                | "markerUnits"
                | "marker-start"
                | "marker-mid"
                | "marker-end"
                | "refX"
                | "refY"
                | "orient"
                | "font-family"
                | "font-size"
                | "font-style"
                | "font-weight"
                | "text-anchor"
                | "dominant-baseline"
                | "dx"
                | "dy"
                | "href"
                | "xlink:href"
                | "role"
                | "aria-label"
                | "aria-hidden"
        );
        if !allowed {
            return Err(format!("SVG 包含不支持的属性：{key}"));
        }
        let value = attr
            .decode_and_unescape_value(decoder)
            .map_err(|e| e.to_string())?;
        if key == "style" && !safe_declarations(&value) {
            return Err("SVG 包含不安全的行内样式".into());
        }
        if key == "type" && name == "style" && value.as_ref() != "text/css" {
            return Err("SVG 样式类型无效".into());
        }
        if matches!(key, "stdDeviation" | "radius")
            && value.split([' ', ',']).filter(|s| !s.is_empty()).any(|n| {
                n.parse::<f64>()
                    .map_or(true, |v| !v.is_finite() || !(0.0..=100.0).contains(&v))
            })
        {
            return Err("SVG 模糊范围超过限制".into());
        }
        if key != "style" && !valid_value(key, &value) {
            return Err(format!("SVG 属性不安全：{key}"));
        }
        if name == "svg" && matches!(key, "width" | "height") {
            dimensions[if key == "width" { 0 } else { 1 }] = dimension(&value)?;
        }
    }
    if let [Some(w), Some(h)] = dimensions {
        if w * h > (32 * 1024 * 1024) as f64 {
            return Err("SVG 像素数超过限制".into());
        }
    }
    Ok(())
}
pub fn validate(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() as u64 > LIMIT {
        return Err("SVG 为空或超过 2 MB".into());
    }
    std::str::from_utf8(bytes).map_err(|_| "SVG 必须使用 UTF-8")?;
    let mut reader = Reader::from_reader(bytes);
    let mut depth = 0usize;
    let mut count = 0usize;
    let mut seen_root = false;
    let mut style_depth = None;
    let mut style_text = String::new();
    let mut filters = 0usize;
    loop {
        match reader
            .read_event()
            .map_err(|e| format!("SVG 格式无效：{e}"))?
        {
            Event::Start(element) => {
                if depth == 0 && seen_root {
                    return Err("SVG 只能有一个根元素".into());
                }
                if style_depth.is_some() {
                    return Err("SVG 样式元素不能包含嵌套元素".into());
                }
                validate_element(&element, reader.decoder(), depth == 0)?;
                let is_style = element.name().as_ref() == b"style";
                if element.name().as_ref().starts_with(b"fe") {
                    filters += 1;
                    if filters > 256 {
                        return Err("SVG 滤镜过多".into());
                    }
                }
                seen_root = true;
                count += 1;
                depth += 1;
                if is_style {
                    style_depth = Some(depth);
                    style_text.clear();
                }
                if depth > MAX_DEPTH || count > MAX_ELEMENTS {
                    return Err("SVG 结构超过限制".into());
                }
            }
            Event::Empty(element) => {
                if depth == 0 && seen_root {
                    return Err("SVG 只能有一个根元素".into());
                }
                if style_depth.is_some() {
                    return Err("SVG 样式元素不能包含嵌套元素".into());
                }
                validate_element(&element, reader.decoder(), depth == 0)?;
                if element.name().as_ref().starts_with(b"fe") {
                    filters += 1;
                    if filters > 256 {
                        return Err("SVG 滤镜过多".into());
                    }
                }
                seen_root = true;
                count += 1;
                if count > MAX_ELEMENTS {
                    return Err("SVG 元素过多".into());
                }
            }
            Event::End(_) => {
                if style_depth == Some(depth) {
                    if !safe_stylesheet(&style_text) {
                        return Err("SVG 样式表不安全或不受支持".into());
                    }
                    style_depth = None;
                }
                depth = depth.checked_sub(1).ok_or("SVG 结构无效")?;
            }
            Event::Decl(decl) => {
                if seen_root {
                    return Err("SVG 声明位置无效".into());
                }
                if let Some(encoding) = decl.encoding() {
                    let encoding = encoding.map_err(|e| e.to_string())?;
                    if !encoding.eq_ignore_ascii_case(b"utf-8") {
                        return Err("SVG 必须使用 UTF-8".into());
                    }
                }
            }
            Event::DocType(_) | Event::PI(_) => return Err("SVG 不允许外部引用或处理指令".into()),
            Event::GeneralRef(reference) => {
                if style_depth.is_some() || depth == 0 {
                    return Err("SVG 样式不允许实体".into());
                }
                let name = std::str::from_utf8(&reference).map_err(|e| e.to_string())?;
                let predefined = matches!(name, "amp" | "lt" | "gt" | "quot" | "apos");
                let numeric = name
                    .strip_prefix("#x")
                    .and_then(|v| u32::from_str_radix(v, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|v| v.parse::<u32>().ok()))
                    .and_then(char::from_u32)
                    .is_some();
                if !predefined && !numeric {
                    return Err("SVG 不允许自定义实体".into());
                }
            }
            Event::Text(text) => {
                if style_depth.is_some() {
                    style_text.push_str(std::str::from_utf8(&text).map_err(|e| e.to_string())?);
                    if style_text.len() > 128 * 1024 {
                        return Err("SVG 样式表过大".into());
                    };
                    if style_text.len() > 128 * 1024 {
                        return Err("SVG 样式表过大".into());
                    }
                }
                if depth == 0 && !text.iter().all(u8::is_ascii_whitespace) {
                    return Err("SVG 根元素外存在文本".into());
                }
            }
            Event::CData(text) if style_depth.is_some() => {
                style_text.push_str(std::str::from_utf8(&text).map_err(|e| e.to_string())?);
                if style_text.len() > 128 * 1024 {
                    return Err("SVG 样式表过大".into());
                }
            }
            Event::CData(_) if depth == 0 => return Err("SVG 根元素外存在文本".into()),
            Event::Eof => break,
            _ => (),
        }
    }
    if !seen_root || depth != 0 {
        return Err("SVG 缺少完整根元素".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::validate;
    #[test]
    fn supports_static_css_and_filters_without_external_resources() {
        assert!(validate(br"<svg><text>A &amp; B</text></svg>").is_ok());
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><style type="text/css"><![CDATA[.ink, path { fill: #123; stroke: rgb(0, 0, 0); stroke-width: 2 }]]></style><defs><filter id="shadow"><feGaussianBlur stdDeviation="2"/><feOffset dx="2" dy="3"/></filter></defs><path class="ink" style="fill: url(#paint); opacity: 0.7" filter="url(#shadow)" d="M0 0L20 20"/></svg>"##;
        assert!(validate(svg).is_ok());
        for value in [
            r#"<svg><style>@import url(https://example.com/x);</style></svg>"#,
            r#"<svg><style>.x{fill:url(https://example.com/a)}</style></svg>"#,
            r#"<svg><path style="fill: u\72l(https://example.com/a)"/></svg>"#,
            r#"<svg><style>.x{fill:expression(alert(1))}</style></svg>"#,
            r#"<svg><filter><feGaussianBlur stdDeviation="100000"/></filter></svg>"#,
        ] {
            assert!(validate(value.as_bytes()).is_err(), "{value}");
        }
    }
    #[test]
    fn allows_self_contained_svg_and_rejects_active_content() {
        assert!(validate(br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><path fill="url(#g)" d="M0 0L10 10"/></svg>"##).is_ok());
        for svg in [
            r#"<svg><script>alert(1)</script></svg>"#,
            r#"<svg><image href="https://example.com/x"/></svg>"#,
            r#"<svg onload="alert(1)"/>"#,
            r#"<svg><use href="https://example.com/a.svg#x"/></svg>"#,
            r#"<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///secret">]><svg>&x;</svg>"#,
            r#"<svg><foreignObject/></svg>"#,
            r#"<svg><path style="fill:url(https://example.com)"/></svg>"#,
            r#"<svg><use href="&#x68;ttps://example.com"/></svg>"#,
            r#"<svg width="16384" height="16384"/>"#,
            r#"<svg width="100000%"/>"#,
            r#"<svg xmlns="https://example.com/evil"/>"#,
        ] {
            assert!(validate(svg.as_bytes()).is_err(), "{svg}");
        }
    }
}
