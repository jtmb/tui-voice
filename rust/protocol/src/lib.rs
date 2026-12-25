//! Browser microphone ingress. The authenticated transport supplies the client
//! identity separately; a frame can never nominate its own principal.

pub const VERSION: u8 = 1;
pub const SAMPLE_RATE: usize = 16_000;
pub const MAX_SAMPLES: usize = SAMPLE_RATE / 10;
// Version, run generation, turn, sequence, payload byte count (big-endian).
pub const HEADER: usize = 1 + 8 + 8 + 8 + 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stream {
    pub run: u64,
    pub turn: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reject {
    Version,
    Length,
    Owner,
    Stream,
    Sequence,
    Closed,
}

fn check_length(bytes: usize) -> Result<(), Reject> {
    if bytes == 0 || bytes > MAX_SAMPLES * 2 || bytes & 1 != 0 {
        return Err(Reject::Length);
    }
    Ok(())
}

/// Audio is always signed 16-bit mono little-endian PCM, never a path or URL.
pub fn encode(stream: Stream, sequence: u64, samples: &[i16]) -> Result<Vec<u8>, Reject> {
    let bytes = std::mem::size_of_val(samples);
    check_length(bytes)?;
    let mut packet = Vec::with_capacity(HEADER + bytes);
    packet.push(VERSION);
    packet.extend(stream.run.to_be_bytes());
    packet.extend(stream.turn.to_be_bytes());
    packet.extend(sequence.to_be_bytes());
    packet.extend((bytes as u16).to_be_bytes());
    for sample in samples {
        packet.extend(sample.to_le_bytes());
    }
    Ok(packet)
}

/// Created only on explicit capture start. Drop on mute/disconnect and issue
/// a fresh stream on resume; do not re-open an old sequence space.
pub struct Ingress<Client> {
    owner: Client,
    stream: Stream,
    next: Option<u64>,
}

impl<Client: Eq> Ingress<Client> {
    pub fn new(owner: Client, stream: Stream) -> Self {
        Self {
            owner,
            stream,
            next: Some(0),
        }
    }

    pub fn close(&mut self) {
        self.next = None;
    }

    pub fn accept<'a>(&mut self, client: &Client, packet: &'a [u8]) -> Result<&'a [u8], Reject> {
        if client != &self.owner {
            return Err(Reject::Owner);
        }
        let next = self.next.ok_or(Reject::Closed)?;
        let header = packet.get(..HEADER).ok_or(Reject::Length)?;
        if header[0] != VERSION {
            return Err(Reject::Version);
        }
        let pcm = &packet[HEADER..];
        check_length(pcm.len())?;
        if usize::from(u16::from_be_bytes([header[25], header[26]])) != pcm.len() {
            return Err(Reject::Length);
        }
        if header[1..9] != self.stream.run.to_be_bytes()
            || header[9..17] != self.stream.turn.to_be_bytes()
        {
            return Err(Reject::Stream);
        }
        if header[17..25] != next.to_be_bytes() {
            return Err(Reject::Sequence);
        }
        self.next = next.checked_add(1);
        Ok(pcm)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: Stream = Stream { run: 9, turn: 4 };

    #[test]
    fn only_in_order_owned_audio_advances() {
        let mut rx = Ingress::new("phone", ID);
        let first = encode(ID, 0, &[-2, 256]).unwrap();
        let second = encode(ID, 1, &[1]).unwrap();
        assert_eq!(rx.accept(&"other", &first), Err(Reject::Owner));
        assert_eq!(rx.accept(&"phone", &second), Err(Reject::Sequence));
        for old in [Stream { run: 8, ..ID }, Stream { turn: 3, ..ID }] {
            let packet = encode(old, 0, &[1]).unwrap();
            assert_eq!(rx.accept(&"phone", &packet), Err(Reject::Stream));
        }
        assert_eq!(rx.accept(&"phone", &first).unwrap(), &[254, 255, 0, 1]);
        assert_eq!(rx.accept(&"phone", &first), Err(Reject::Sequence));
        rx.close();
        assert_eq!(rx.accept(&"phone", &second), Err(Reject::Closed));
    }

    #[test]
    fn malformed_frames_never_consume_sequence() {
        let mut rx = Ingress::new(1, ID);
        assert_eq!(encode(ID, 0, &[]), Err(Reject::Length));
        assert_eq!(encode(ID, 0, &[0; MAX_SAMPLES + 1]), Err(Reject::Length));
        let mut packet = encode(ID, 0, &[0; MAX_SAMPLES]).unwrap();
        for end in 0..packet.len() {
            assert_eq!(rx.accept(&1, &packet[..end]), Err(Reject::Length));
        }
        packet[0] = VERSION + 1;
        assert_eq!(rx.accept(&1, &packet), Err(Reject::Version));
        packet[0] = VERSION;
        packet.extend([0, 0]);
        assert_eq!(rx.accept(&1, &packet), Err(Reject::Length));
        packet.truncate(HEADER + 2 * MAX_SAMPLES);
        assert_eq!(rx.accept(&1, &packet).unwrap().len(), MAX_SAMPLES * 2);
    }
}
