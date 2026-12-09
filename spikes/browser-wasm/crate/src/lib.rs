//! Native state for the spike's checksum datastore: named byte buffers and their CRC-32.

use wasm_bindgen::prelude::*;

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &byte in bytes {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Entries live in WASM linear memory until the JS side calls `free()`.
#[wasm_bindgen]
pub struct ChecksumStore {
    names: Vec<String>,
    checksums: Vec<u32>,
}

#[wasm_bindgen]
impl ChecksumStore {
    #[wasm_bindgen(constructor)]
    pub fn new() -> ChecksumStore {
        ChecksumStore { names: Vec::new(), checksums: Vec::new() }
    }

    /// Stores the CRC-32 of `bytes` under `name` and returns it.
    pub fn add(&mut self, name: String, bytes: &[u8]) -> u32 {
        let checksum = crc32(bytes);
        self.names.push(name);
        self.checksums.push(checksum);
        checksum
    }

    pub fn len(&self) -> usize {
        self.names.len()
    }

    pub fn name(&self, index: usize) -> String {
        self.names[index].clone()
    }

    pub fn checksum(&self, index: usize) -> u32 {
        self.checksums[index]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_matches_reference_values() {
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }
}
