//! Return a UTF-16 slice boundary, not a UTF-8 byte count. Only the bounded
//! lookahead is available to this module. No audio or persistent text state.
#[link(wasm_import_module = "env")]
extern "C" {
    fn unit(index: u32) -> u32;
}

fn whitespace(c: u32) -> bool {
    // ECMAScript \s includes BOM but excludes NEXT LINE.
    matches!(c, 9..=13 | 32 | 0xa0 | 0x1680 | 0x2000..=0x200a |
        0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

#[no_mangle]
pub extern "C" fn boundary(len: u32) -> u32 {
    if len == 0 || len > 120 {
        return 0;
    }
    // SAFETY: the only import is a synchronous read of a checked string index.
    let get = |i| unsafe { unit(i) };
    let mut last = 0;
    for i in 0..=110 {
        if i == len {
            return i;
        }
        let c = get(i);
        if i > 0 && whitespace(c) {
            last = i + 1;
        }
        if matches!(c, 10 | 13 | 0x2028 | 0x2029) {
            break;
        }
    }
    if last != 0 {
        return last;
    }
    // Unbroken words: consume at most 60 Unicode code points, including
    // unpaired surrogates as single units just like the JS string iterator.
    let mut i = 0;
    for _ in 0..60 {
        if i == len {
            break;
        }
        let first = get(i);
        i += 1;
        if (0xd800..=0xdbff).contains(&first) && i < len && (0xdc00..=0xdfff).contains(&get(i)) {
            i += 1;
        }
    }
    i
}
