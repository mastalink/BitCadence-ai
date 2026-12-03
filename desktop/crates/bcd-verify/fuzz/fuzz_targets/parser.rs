#![no_main]

use std::io::Cursor;

use libfuzzer_sys::fuzz_target;

fuzz_target!(|bytes: &[u8]| {
    let _ = bcd_verify::verify(Cursor::new(bytes), Some(b"public fuzz key"));
});
