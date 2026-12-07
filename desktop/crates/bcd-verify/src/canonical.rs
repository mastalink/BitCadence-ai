use std::fmt::Write;

use time::{Date, Duration, Time, Weekday};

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
    let (date, tail) = [10, 8].into_iter().find_map(|end| {
        let date = iso_date(text.get(..end)?.as_bytes())?;
        Some((date, text.get(end..)?))
    })?;
    let tail = tail.get(tail.chars().next()?.len_utf8()..)?;
    let (clock, offset) = if let Some(clock) = tail.strip_suffix('Z') {
        (clock, Duration::ZERO)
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
    let time = Time::from_hms_micro(hours as u8, minutes as u8, seconds as u8, micros).ok()?;
    let utc = date.with_time(time).checked_sub(offset)?;
    if !(1..=9999).contains(&utc.year()) || date.year() == 0 {
        return None;
    }
    let (year, month, day) = utc.date().to_calendar_date();
    let (hours, minutes, seconds) = utc.as_hms();
    let base = format!(
        "{year:04}-{:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}",
        u8::from(month)
    );
    let micros = utc.microsecond();
    let normalized = format!("{base}.{micros:06}+00:00");
    let legacy = (micros == 0).then(|| format!("{base}+00:00"));
    Some((normalized, legacy))
}

fn iso_date(text: &[u8]) -> Option<Date> {
    let year = (two_digits(text.get(..2)?)? * 100 + two_digits(text.get(2..4)?)?) as i32;
    match text.get(4..)? {
        [b'-', b'W', a, b, b'-', day] | [b'W', a, b, day] => {
            let week = two_digits(&[*a, *b])? as u8;
            let day = match day {
                b'1' => Weekday::Monday,
                b'2' => Weekday::Tuesday,
                b'3' => Weekday::Wednesday,
                b'4' => Weekday::Thursday,
                b'5' => Weekday::Friday,
                b'6' => Weekday::Saturday,
                b'7' => Weekday::Sunday,
                _ => return None,
            };
            Date::from_iso_week_date(year, week, day).ok()
        }
        [b'-', a, b, b'-', c, d] | [a, b, c, d] => {
            let month = (two_digits(&[*a, *b])? as u8).try_into().ok()?;
            let day = two_digits(&[*c, *d])? as u8;
            Date::from_calendar_date(year, month, day).ok()
        }
        _ => None,
    }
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

#[cfg(test)]
mod tests {
    use super::timestamp;

    #[test]
    fn timestamp_keeps_compact_and_iso_week_forms() {
        let expected = timestamp("2021-01-03T00:01:02.123456Z");
        assert_eq!(
            expected,
            Some(("2021-01-03T00:01:02.123456+00:00".into(), None))
        );
        assert_eq!(timestamp("20210103T000102,123456Z"), expected);
        assert_eq!(timestamp("2020-W53-6T23:01:02.123456-01:00"), expected);
        assert_eq!(timestamp("2020W537T000102.123456+0000"), expected);
        assert_eq!(timestamp("2021-W53-1T00:01:02Z"), None);
        assert_eq!(timestamp("0001-01-01T00:00:00+01:00"), None);
    }
}
