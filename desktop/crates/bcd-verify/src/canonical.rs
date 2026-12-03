use std::fmt::Write;

use chrono::{Datelike, Duration, NaiveDate, NaiveTime, Timelike};

use crate::json::Value;

pub(crate) fn write_object<'a>(
    output: &mut String,
    fields: impl IntoIterator<Item = (&'a str, &'a Value)>,
) {
    output.push('{');
    for (index, (key, value)) in fields.into_iter().enumerate() {
        if index != 0 {
            output.push(',');
        }
        string(output, key);
        output.push(':');
        write_value(output, value);
    }
    output.push('}');
}

fn write_value(output: &mut String, value: &Value) {
    match value {
        Value::Null => output.push_str("null"),
        Value::Bool(value) => output.push_str(if *value { "true" } else { "false" }),
        Value::Integer(value) => output.push_str(value),
        Value::Float(value) => float(output, *value),
        Value::String(value) => string(output, value),
        Value::Array(values) => {
            output.push('[');
            for (index, value) in values.iter().enumerate() {
                if index != 0 {
                    output.push(',');
                }
                write_value(output, value);
            }
            output.push(']');
        }
        Value::Object(fields) => {
            write_object(
                output,
                fields.iter().map(|(key, value)| (key.as_str(), value)),
            );
        }
    }
}

fn string(output: &mut String, value: &str) {
    output.push('"');
    for unit in value.encode_utf16() {
        match unit {
            0x22 => output.push_str("\\\""),
            0x5c => output.push_str("\\\\"),
            0x08 => output.push_str("\\b"),
            0x09 => output.push_str("\\t"),
            0x0a => output.push_str("\\n"),
            0x0c => output.push_str("\\f"),
            0x0d => output.push_str("\\r"),
            0x20..=0x7e => output.push(char::from(unit as u8)),
            _ => write!(output, "\\u{unit:04x}").expect("writing to String cannot fail"),
        }
    }
    output.push('"');
}

fn float(output: &mut String, value: f64) {
    if value.is_sign_negative() {
        output.push('-');
    }
    if value == 0.0 {
        output.push_str("0.0");
        return;
    }
    // Ryu supplies the shortest round-trippable digits with ties rounded to even.
    // Apply Python's decimal placement and exponent spelling to those digits.
    let mut buffer = ryu::Buffer::new();
    let printed = buffer.format_finite(value.abs());
    let (mantissa, exponent) =
        printed
            .split_once('e')
            .map_or((printed, 0), |(mantissa, exponent)| {
                (
                    mantissa,
                    exponent
                        .parse::<i32>()
                        .expect("Ryu emits a decimal exponent"),
                )
            });
    let point = mantissa.find('.').unwrap_or(mantissa.len()) as i32;
    let digits = mantissa.replace('.', "");
    let significant = digits.trim_start_matches('0');
    let exponent = exponent + point - (digits.len() - significant.len()) as i32 - 1;
    let significant = significant.trim_end_matches('0');
    if !(-4..16).contains(&exponent) {
        output.push_str(&significant[..1]);
        if significant.len() > 1 {
            output.push('.');
            output.push_str(&significant[1..]);
        }
        write!(output, "e{exponent:+03}").expect("writing to String cannot fail");
    } else if exponent < 0 {
        output.push_str("0.");
        for _ in 0..(-exponent - 1) {
            output.push('0');
        }
        output.push_str(significant);
    } else {
        let point = exponent as usize + 1;
        if point < significant.len() {
            output.push_str(&significant[..point]);
            output.push('.');
            output.push_str(&significant[point..]);
        } else {
            output.push_str(significant);
            for _ in significant.len()..point {
                output.push('0');
            }
            output.push_str(".0");
        }
    }
}

pub(crate) fn timestamp(text: &str) -> Option<(String, Option<String>)> {
    let (date, tail) = [
        (10, "%Y-%m-%d"),
        (8, "%Y%m%d"),
        (10, "%G-W%V-%u"),
        (8, "%GW%V%u"),
    ]
    .into_iter()
    .find_map(|(end, pattern)| {
        let date_text = text.get(..end)?;
        if !date_text.as_bytes().first()?.is_ascii_digit() {
            return None;
        }
        let date = NaiveDate::parse_from_str(date_text, pattern).ok()?;
        // Chrono accepts some relaxed spellings. ISO fields here have fixed widths.
        (date.format(pattern).to_string() == date_text).then_some((date, text.get(end..)?))
    })?;
    let tail = tail.get(tail.chars().next()?.len_utf8()..)?;
    let (clock, offset) = if let Some(clock) = tail.strip_suffix('Z') {
        (clock, Duration::zero())
    } else {
        let split = tail.find(['+', '-'])?;
        let (clock, zone) = tail.split_at(split);
        let (hours, minutes, seconds, micros) = time_parts(&zone[1..])?;
        // Python permits normalized offset components within one day.
        let seconds = i64::from(hours) * 3600 + i64::from(minutes) * 60 + i64::from(seconds);
        if seconds >= 86400 {
            return None;
        }
        let offset = Duration::seconds(seconds)
            + Duration::microseconds(if seconds == 0 { 0 } else { i64::from(micros) });
        (
            clock,
            if zone.starts_with('-') {
                -offset
            } else {
                offset
            },
        )
    };
    let (hours, minutes, seconds, micros) = time_parts(clock)?;
    let time = NaiveTime::from_hms_micro_opt(hours, minutes, seconds, micros)?;
    let utc = date.and_time(time).checked_sub_signed(offset)?;
    if !(1..=9999).contains(&utc.year()) || date.year() == 0 {
        return None;
    }
    let base = utc.format("%Y-%m-%dT%H:%M:%S");
    let micros = utc.nanosecond() / 1000;
    let normalized = format!("{base}.{micros:06}+00:00");
    let legacy = (micros == 0).then(|| format!("{base}+00:00"));
    Some((normalized, legacy))
}

fn time_parts(text: &str) -> Option<(u32, u32, u32, u32)> {
    let (clock, fraction) = text
        .split_once(['.', ','])
        .map_or((text, None), |(clock, fraction)| (clock, Some(fraction)));
    let mut components = [0; 3];
    let bytes = clock.as_bytes();
    if clock.contains(':') {
        if !matches!(clock.len(), 5 | 8) {
            return None;
        }
        for (slot, digits) in components.iter_mut().zip(clock.split(':')) {
            *slot = two_digits(digits.as_bytes())?;
        }
    } else {
        if !matches!(clock.len(), 2 | 4 | 6) {
            return None;
        }
        for (slot, digits) in components.iter_mut().zip(bytes.chunks_exact(2)) {
            *slot = two_digits(digits)?;
        }
    }
    let mut micros = 0;
    if let Some(fraction) = fraction {
        if fraction.is_empty() || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        for (slot, byte) in (0..6).zip(fraction.bytes()) {
            micros += u32::from(byte - b'0') * 10u32.pow(5 - slot);
        }
    }
    Some((components[0], components[1], components[2], micros))
}

fn two_digits(digits: &[u8]) -> Option<u32> {
    match digits {
        [a @ b'0'..=b'9', b @ b'0'..=b'9'] => Some(u32::from(a - b'0') * 10 + u32::from(b - b'0')),
        _ => None,
    }
}
