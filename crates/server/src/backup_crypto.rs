//! Passphrase encryption of database backups (`.lvbackup`, format `LVBACKUP1`).
//!
//! Layout: magic `LVBACKUP1\n`, Argon2id `m_cost` (KiB), `t_cost`, `p_cost` as little-endian
//! `u32`, 16-byte salt, 12-byte nonce, then ChaCha20-Poly1305 ciphertext plus tag. The whole
//! header is the AEAD associated data, so any change to it fails authentication.

use argon2::{Algorithm, Argon2, Params, Version};
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};

pub(crate) const MAGIC: &[u8] = b"LVBACKUP1\n";
const SALT_LEN: usize = 16;
const HEADER_LEN: usize = MAGIC.len() + 12 + SALT_LEN + NONCE_LEN;
const TAG_LEN: usize = 16;
/// Framing overhead added around the plaintext (`HEADER_LEN + TAG_LEN`).
pub const OVERHEAD_BYTES: usize = HEADER_LEN + TAG_LEN;
/// Parameters written by this version.
const M_COST_KIB: u32 = 64 * 1024;
const T_COST: u32 = 3;
const P_COST: u32 = 1;
/// Upper bounds accepted when reading, so a crafted header cannot demand unbounded memory or time.
/// Every version so far writes 64 MiB. This memory adds to the file, which is already in memory.
const MAX_M_COST_KIB: u32 = 128 * 1024;
const MAX_T_COST: u32 = 10;
const MAX_P_COST: u32 = 4;
pub(crate) const MIN_PASSPHRASE_CHARS: usize = 12;
/// Largest plaintext sealed or opened in memory.
pub(crate) const MAX_PLAINTEXT_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CryptoError {
    /// Wrong passphrase, tampered or truncated file, or unsupported parameters.
    Decrypt,
    /// Key derivation or the OS random source failed.
    Internal,
}

fn wipe_bytes(bytes: &mut [u8]) {
    bytes.fill(0);
    std::hint::black_box(bytes);
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

fn derive_key(
    passphrase: &[u8],
    salt: &[u8],
    m: u32,
    t: u32,
    p: u32,
) -> Result<LessSafeKey, CryptoError> {
    let params = Params::new(m, t, p, Some(32)).map_err(|_| CryptoError::Decrypt)?;
    let mut key = [0_u8; 32];
    let derived = Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase, salt, &mut key);
    if derived.is_err() {
        wipe_bytes(&mut key);
        return Err(CryptoError::Internal);
    }
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, &key);
    wipe_bytes(&mut key);
    let unbound = unbound.map_err(|_| CryptoError::Internal)?;
    Ok(LessSafeKey::new(unbound))
}

/// Encrypts an entire file at `path` directly into a single `.lvbackup` allocation (`HEADER + plaintext + TAG`).
pub(crate) fn encrypt_file(
    passphrase: &str,
    path: &std::path::Path,
    size: usize,
) -> Result<Vec<u8>, CryptoError> {
    use std::io::Read as _;

    if size as u64 > MAX_PLAINTEXT_BYTES {
        return Err(CryptoError::Internal);
    }
    let total = HEADER_LEN
        .checked_add(size)
        .and_then(|n| n.checked_add(TAG_LEN))
        .ok_or(CryptoError::Internal)?;
    let mut out = Vec::with_capacity(total);
    out.resize(HEADER_LEN + size, 0);
    let mut file = std::fs::File::open(path).map_err(|_| CryptoError::Internal)?;
    file.read_exact(&mut out[HEADER_LEN..])
        .map_err(|_| CryptoError::Internal)?;
    seal_in_place(passphrase, &mut out)?;
    Ok(out)
}

/// Encrypts `plaintext` into a complete `.lvbackup` byte string in place (single buffer allocation).
#[cfg(test)]
pub(crate) fn encrypt(passphrase: &str, mut plaintext: Vec<u8>) -> Result<Vec<u8>, CryptoError> {
    let plain_len = plaintext.len();
    if plain_len as u64 > MAX_PLAINTEXT_BYTES {
        return Err(CryptoError::Internal);
    }
    plaintext.reserve_exact(HEADER_LEN + TAG_LEN);
    plaintext.resize(HEADER_LEN + plain_len, 0);
    plaintext.copy_within(0..plain_len, HEADER_LEN);
    seal_in_place(passphrase, &mut plaintext)?;
    Ok(plaintext)
}

fn seal_in_place(passphrase: &str, buf: &mut Vec<u8>) -> Result<(), CryptoError> {
    if buf.len() < HEADER_LEN {
        return Err(CryptoError::Internal);
    }
    let mut salt = [0_u8; SALT_LEN];
    let mut nonce = [0_u8; NONCE_LEN];
    getrandom::fill(&mut salt).map_err(|_| CryptoError::Internal)?;
    getrandom::fill(&mut nonce).map_err(|_| CryptoError::Internal)?;

    let key = derive_key(passphrase.as_bytes(), &salt, M_COST_KIB, T_COST, P_COST)?;
    buf[..MAGIC.len()].copy_from_slice(MAGIC);
    let mut offset = MAGIC.len();
    for value in [M_COST_KIB, T_COST, P_COST] {
        buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        offset += 4;
    }
    buf[offset..offset + SALT_LEN].copy_from_slice(&salt);
    buf[offset + SALT_LEN..HEADER_LEN].copy_from_slice(&nonce);

    let (header, body) = buf.split_at_mut(HEADER_LEN);
    let tag = key
        .seal_in_place_separate_tag(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(&*header),
            body,
        )
        .map_err(|_| CryptoError::Internal)?;
    buf.extend_from_slice(tag.as_ref());
    Ok(())
}

/// Decrypts a complete `.lvbackup` byte string. Every failure is the same opaque `Decrypt`.
pub(crate) fn decrypt(passphrase: &str, mut file: Vec<u8>) -> Result<Vec<u8>, CryptoError> {
    if file.len() < HEADER_LEN + TAG_LEN || !file.starts_with(MAGIC) {
        return Err(CryptoError::Decrypt);
    }
    let word = |at: usize| u32::from_le_bytes(file[at..at + 4].try_into().unwrap_or([0; 4]));
    let (m, t, p) = (
        word(MAGIC.len()),
        word(MAGIC.len() + 4),
        word(MAGIC.len() + 8),
    );
    if m > MAX_M_COST_KIB || t > MAX_T_COST || p > MAX_P_COST {
        return Err(CryptoError::Decrypt);
    }
    let salt_at = MAGIC.len() + 12;
    let nonce: [u8; NONCE_LEN] = file[salt_at + SALT_LEN..HEADER_LEN]
        .try_into()
        .map_err(|_| CryptoError::Decrypt)?;
    let key = derive_key(
        passphrase.as_bytes(),
        &file[salt_at..salt_at + SALT_LEN],
        m,
        t,
        p,
    )?;
    let (header, body) = file.split_at_mut(HEADER_LEN);
    let plain_len = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce),
            Aad::from(&*header),
            body,
        )
        .map_err(|_| CryptoError::Decrypt)?
        .len();
    if plain_len as u64 > MAX_PLAINTEXT_BYTES {
        return Err(CryptoError::Decrypt);
    }
    file.copy_within(HEADER_LEN..HEADER_LEN + plain_len, 0);
    file.truncate(plain_len);
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_rejections() {
        let sealed = encrypt("correct horse battery", b"SQLite format 3\0data".to_vec()).unwrap();
        assert!(sealed.starts_with(MAGIC));
        assert_eq!(
            decrypt("correct horse battery", sealed.clone()).unwrap(),
            b"SQLite format 3\0data"
        );
        assert_eq!(
            decrypt("wrong passphrase!!", sealed.clone()),
            Err(CryptoError::Decrypt)
        );
        // A flipped bit in the header, the body or the tag is detected.
        for index in [MAGIC.len() + 1, HEADER_LEN + 2, sealed.len() - 1] {
            let mut tampered = sealed.clone();
            tampered[index] ^= 1;
            assert_eq!(
                decrypt("correct horse battery", tampered),
                Err(CryptoError::Decrypt)
            );
        }
        assert_eq!(
            decrypt("x", sealed[..20].to_vec()),
            Err(CryptoError::Decrypt)
        );
        assert_eq!(OVERHEAD_BYTES, 66);
        assert_eq!(
            sealed.len(),
            b"SQLite format 3\0data".len() + OVERHEAD_BYTES
        );
    }
}
