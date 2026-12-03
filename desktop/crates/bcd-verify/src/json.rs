//! Streaming JSON framing with strict object keys and lossless integer tokens.
use std::collections::{BTreeMap, BTreeSet};
use std::io::BufRead;

use crate::{InputError, InputResult};

pub(crate) type Object = BTreeMap<String, Value>;

#[derive(Debug, PartialEq)]
pub(crate) enum Value {
    Null,
    Bool(bool),
    Integer(String),
    Float(f64),
    String(String),
    Array(Vec<Value>),
    Object(Object),
}

impl Value {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(value) => Some(value),
            _ => None,
        }
    }

    pub fn as_usize(&self) -> Option<usize> {
        match self {
            Self::Integer(value) => value.parse().ok(),
            _ => None,
        }
    }
}

pub(crate) struct Json<R> {
    reader: R,
    offset: u64,
}

impl<R: BufRead> Json<R> {
    pub fn new(reader: R) -> Self {
        Self { reader, offset: 0 }
    }

    fn peek(&mut self) -> InputResult<Option<u8>> {
        Ok(self.reader.fill_buf()?.first().copied())
    }

    fn byte(&mut self) -> InputResult<Option<u8>> {
        let byte = self.peek()?;
        if byte.is_some() {
            self.reader.consume(1);
            self.offset += 1;
        }
        Ok(byte)
    }

    pub fn token(&mut self) -> InputResult<Option<u8>> {
        while matches!(self.peek()?, Some(b' ' | b'\n' | b'\r' | b'\t')) {
            self.byte()?;
        }
        self.peek()
    }

    fn consume(&mut self, byte: u8) -> InputResult<bool> {
        if self.token()? == Some(byte) {
            self.byte()?;
            return Ok(true);
        }
        Ok(false)
    }

    fn expect(&mut self, byte: u8) -> InputResult<()> {
        if self.consume(byte)? {
            return Ok(());
        }
        Err(self.error(format!("expected '{}'", char::from(byte))))
    }

    fn error(&self, message: impl std::fmt::Display) -> InputError {
        InputError::invalid(format!("{message} at byte {}", self.offset))
    }

    pub fn end(&mut self) -> InputResult<()> {
        if self.token()?.is_some() {
            return Err(self.error("trailing data"));
        }
        Ok(())
    }

    pub fn object(
        &mut self,
        mut field: impl FnMut(&mut Self, String) -> InputResult<()>,
    ) -> InputResult<()> {
        self.expect(b'{')?;
        if self.consume(b'}')? {
            return Ok(());
        }
        let mut keys = BTreeSet::new();
        loop {
            let key = self.string()?;
            if !keys.insert(key.clone()) {
                return Err(self.error("duplicate object key"));
            }
            self.expect(b':')?;
            field(self, key)?;
            if self.consume(b'}')? {
                return Ok(());
            }
            self.expect(b',')?;
        }
    }

    pub fn array(&mut self, mut item: impl FnMut(&mut Self) -> InputResult<()>) -> InputResult<()> {
        self.expect(b'[')?;
        if self.consume(b']')? {
            return Ok(());
        }
        loop {
            item(self)?;
            if self.consume(b']')? {
                return Ok(());
            }
            self.expect(b',')?;
        }
    }

    pub fn string(&mut self) -> InputResult<String> {
        self.expect(b'"')?;
        let mut quoted = vec![b'"'];
        let mut escaped = false;
        while let Some(byte) = self.byte()? {
            quoted.push(byte);
            if escaped {
                escaped = false;
            } else if byte == b'"' {
                return serde_json::from_slice(&quoted).map_err(|err| self.error(err));
            } else if byte == b'\\' {
                escaped = true;
            }
        }
        Err(self.error("unterminated string"))
    }

    fn literal(&mut self, literal: &[u8], value: Value) -> InputResult<Value> {
        for &expected in literal {
            if self.byte()? != Some(expected) {
                return Err(self.error("invalid literal"));
            }
        }
        Ok(value)
    }

    fn digits(&mut self, number: &mut String) -> InputResult<()> {
        let start = number.len();
        while let Some(digit @ b'0'..=b'9') = self.peek()? {
            number.push(char::from(digit));
            self.byte()?;
        }
        if number.len() == start {
            return Err(self.error("expected a digit"));
        }
        Ok(())
    }

    fn number(&mut self) -> InputResult<Value> {
        let mut text = String::new();
        if self.peek()? == Some(b'-') {
            text.push('-');
            self.byte()?;
        }
        if self.peek()? == Some(b'0') {
            text.push('0');
            self.byte()?;
        } else {
            self.digits(&mut text)?;
        }
        if self.peek()? == Some(b'.') {
            text.push('.');
            self.byte()?;
            self.digits(&mut text)?;
        }
        if matches!(self.peek()?, Some(b'e' | b'E')) {
            text.push('e');
            self.byte()?;
            if let Some(sign @ (b'+' | b'-')) = self.peek()? {
                text.push(char::from(sign));
                self.byte()?;
            }
            self.digits(&mut text)?;
        }
        if !text.contains(['.', 'e']) {
            return Ok(Value::Integer(if text == "-0" { "0".into() } else { text }));
        }
        match text.parse::<f64>() {
            Ok(value) if value.is_finite() => Ok(Value::Float(value)),
            _ => Err(self.error("non-finite number")),
        }
    }

    pub fn value(&mut self, depth: u8) -> InputResult<Value> {
        if depth >= 128 {
            return Err(self.error("JSON nesting exceeds 128 levels"));
        }
        match self.token()? {
            Some(b'{') => {
                let mut object = Object::new();
                self.object(|json, key| {
                    object.insert(key, json.value(depth + 1)?);
                    Ok(())
                })?;
                Ok(Value::Object(object))
            }
            Some(b'[') => {
                let mut array = Vec::new();
                self.array(|json| {
                    array.push(json.value(depth + 1)?);
                    Ok(())
                })?;
                Ok(Value::Array(array))
            }
            Some(b'"') => Ok(Value::String(self.string()?)),
            Some(b'n') => self.literal(b"null", Value::Null),
            Some(b't') => self.literal(b"true", Value::Bool(true)),
            Some(b'f') => self.literal(b"false", Value::Bool(false)),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(self.error("expected a JSON value")),
        }
    }

    pub fn skip(&mut self, depth: u8) -> InputResult<()> {
        if depth >= 128 {
            return Err(self.error("JSON nesting exceeds 128 levels"));
        }
        match self.token()? {
            Some(b'{') => self.object(|json, _| json.skip(depth + 1)),
            Some(b'[') => self.array(|json| json.skip(depth + 1)),
            _ => self.value(depth).map(drop),
        }
    }

    pub fn row(&mut self) -> InputResult<Object> {
        match self.value(0)? {
            Value::Object(row) => Ok(row),
            _ => Err(self.error("expected a JSON object")),
        }
    }
}
