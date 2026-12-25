//! One private input pipe per authorized capture. The local supervisor owns
//! the pipe and assigns run/turn. No HTTP, device or filesystem input here.
use std::io::{self, Read, Write};
use tui_voice_protocol::{Ingress, Stream, HEADER, MAX_SAMPLES};

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid Voice frame")
}

fn forward(mut input: impl Read, mut helper: impl Write, stream: Stream) -> io::Result<()> {
    // The pipe itself is the client capability. Its handle is never shared
    // across clients. Never accept identity or an executable from the wire.
    let mut ingress = Ingress::new((), stream);
    let mut frame = [0_u8; HEADER + MAX_SAMPLES * 2];
    loop {
        let mut length = [0; 2];
        input.read_exact(&mut length)?;
        let n = usize::from(u16::from_be_bytes(length));
        if n == 0 {
            // Explicit supervisor drain only. Unexpected EOF propagates as
            // an error and closes the downstream pipe without a terminator.
            ingress.close();
            helper.write_all(&[0, 0])?;
            return helper.flush();
        }
        let packet = frame.get_mut(..n).ok_or_else(invalid)?;
        input.read_exact(packet)?;
        let pcm = ingress.accept(&(), packet).map_err(|_| invalid())?;
        helper.write_all(&(pcm.len() as u16).to_be_bytes())?;
        helper.write_all(pcm)?;
        helper.flush()?;
    }
}

fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    let mut number = || args.next().and_then(|s| s.parse().ok()).ok_or_else(invalid);
    let stream = Stream {
        run: number()?,
        turn: number()?,
    };
    if args.next().is_some() {
        return Err(invalid());
    }
    forward(io::stdin().lock(), io::stdout().lock(), stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tui_voice_protocol::encode;

    const ID: Stream = Stream { run: 1, turn: 2 };

    fn framed() -> Vec<u8> {
        let packet = encode(ID, 0, &[256, -1]).unwrap();
        let mut wire = (packet.len() as u16).to_be_bytes().to_vec();
        wire.extend(packet);
        wire
    }

    #[test]
    fn explicit_drain_only() {
        let mut wire = framed();
        let mut sink = Vec::new();
        assert!(forward(&wire[..], &mut sink, ID).is_err());
        assert_eq!(sink, [0, 4, 0, 1, 255, 255]);
        wire.extend([0, 0]);
        sink.clear();
        forward(&wire[..], &mut sink, ID).unwrap();
        assert_eq!(sink, [0, 4, 0, 1, 255, 255, 0, 0]);
    }

    #[test]
    fn malformed_or_replayed_packets_do_not_reach_helper() {
        for wire in [vec![255, 255], vec![0, 10, 1], vec![0, 1, 0]] {
            let mut sink = Vec::new();
            assert!(forward(&wire[..], &mut sink, ID).is_err());
            assert!(sink.is_empty());
        }
        let mut sink = Vec::new();
        let replay = [framed(), framed()].concat();
        assert!(forward(&replay[..], &mut sink, ID).is_err());
        assert_eq!(sink.len(), 6);
    }
}
