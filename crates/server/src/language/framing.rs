//! LSP's base protocol: each message is a `Content-Length` header, a blank
//! line, and that many bytes of JSON.

use std::io::{self, BufRead, Write};

use serde_json::Value;

/// Writes one message.
pub fn write_message(out: &mut impl Write, message: &Value) -> io::Result<()> {
    let body = serde_json::to_vec(message)?;
    write!(out, "Content-Length: {}\r\n\r\n", body.len())?;
    out.write_all(&body)?;
    out.flush()
}

/// Reads one message; `None` at the end of the input. A body that is not
/// JSON is an `InvalidData` error, after which reading can go on.
pub fn read_message(input: &mut impl BufRead) -> io::Result<Option<Value>> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if input.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        let header = line.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':')
            && name.trim().eq_ignore_ascii_case("content-length")
        {
            length = value.trim().parse::<usize>().ok();
        }
    }
    let length = length.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "a message without Content-Length"))?;
    let mut body = vec![0; length];
    input.read_exact(&mut body)?;
    serde_json::from_slice(&body).map(Some).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn messages_round_trip_with_their_byte_length() {
        let mut out = Vec::new();
        write_message(&mut out, &json!({"a": "한"})).unwrap();
        write_message(&mut out, &json!([1])).unwrap();
        assert!(out.starts_with(b"Content-Length: 11\r\n\r\n{\"a\":\"\xed\x95\x9c\"}"));
        let mut input = io::Cursor::new(out);
        assert_eq!(read_message(&mut input).unwrap(), Some(json!({"a": "한"})));
        assert_eq!(read_message(&mut input).unwrap(), Some(json!([1])));
        assert_eq!(read_message(&mut input).unwrap(), None);
    }

    #[test]
    fn other_headers_and_header_case_are_accepted() {
        let text = "content-length: 2\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n{}";
        assert_eq!(read_message(&mut io::Cursor::new(text)).unwrap(), Some(json!({})));
    }

    #[test]
    fn a_bad_body_is_an_error_and_the_next_message_still_reads() {
        let text = "Content-Length: 3\r\n\r\n{x}Content-Length: 2\r\n\r\n{}";
        let mut input = io::Cursor::new(text);
        assert_eq!(read_message(&mut input).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(read_message(&mut input).unwrap(), Some(json!({})));
    }

    #[test]
    fn a_missing_length_is_an_error() {
        let err = read_message(&mut io::Cursor::new("X: 1\r\n\r\n{}")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }
}
