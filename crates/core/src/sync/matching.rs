//! Pairs the media of this device with the server's copies of the same files (ADR 0007).
//!
//! Each installation creates its own media ids, so study data can only travel once both sides
//! know which ids name the same file. [`match_media`] decides that from what is already known
//! about each file; it reads no database, disk or network.
//!
//! A wrong pair mixes the study data of two lessons, while a missing one only waits. Whatever
//! the rules cannot tell apart stays unmatched.
//!
//! # Rules, strongest first
//!
//! 1. A stored pair is kept while both files are listed, even if one of them changed. It is
//!    dropped when the contents differ and one of them is, by its hash, another file on the
//!    opposite side: the files traded places. Stored pairs that share a file are all dropped.
//! 2. Same content with one unpaired copy on each side.
//! 3. Same content with several copies: the course that shares the most pairs, then the longest
//!    matching path ending. Each copy must be the single best choice of the other.
//! 4. Without a hash on one side or both: same size and same file name, unique among all the
//!    files of each side, and neither file still has an unpaired copy by hash to choose from.
//!
//! Two different hashes never form a pair, and neither do empty files, which are all alike.
//! After a rule finds pairs the rules start again, because each pair may settle another tie.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

/// How many times the rules start again. Real libraries settle in a few rounds; the limit only
/// bounds a contrived list in which every pair settles the next tie, and leaves the rest unmatched.
const MAX_ROUNDS: usize = 32;

/// What the matcher needs to know about a media file, local or remote.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct SyncMedia {
    /// Opaque media identifier, unique within its side.
    pub media_id: String,
    /// Course that holds the file. Local and remote course ids are unrelated.
    pub course_id: String,
    /// Path of the file relative to the course, as stored by the side that lists it.
    pub path: String,
    /// File size in bytes.
    pub size: i64,
    /// Sampled content hash (`media.content_hash`), when known.
    pub hash: Option<String>,
}

/// A local media and the server's media for the same file.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct MediaPair {
    /// Media id on this device.
    pub local_media_id: String,
    /// Media id on the server.
    pub remote_media_id: String,
}

/// Pairs local and remote media one to one, following the rules of this module.
///
/// The result is the complete new set of pairs, sorted by local id: a stored pair that is not in
/// it no longer holds. It does not depend on the order of the inputs, and passing it back as
/// `stored` returns it unchanged.
///
/// `local` must include files that are temporarily missing; leaving one out drops its pair.
pub fn match_media(
    local: &[SyncMedia],
    remote: &[SyncMedia],
    stored: &[MediaPair],
) -> Vec<MediaPair> {
    let mut matcher = Matcher::new(local, remote);
    matcher.add(matcher.still_valid(stored));

    for _ in 0..MAX_ROUNDS {
        let mut found = matcher.by_only_copy();
        if found.is_empty() {
            found = matcher.by_course_and_path();
        }
        if found.is_empty() {
            found = matcher.by_name_and_size();
        }
        if found.is_empty() {
            break;
        }
        matcher.add(found);
    }

    let mut pairs: Vec<MediaPair> = matcher
        .pairs
        .iter()
        .map(|&(local, remote)| MediaPair {
            local_media_id: matcher.files[local].media.media_id.clone(),
            remote_media_id: matcher.files[remote].media.media_id.clone(),
        })
        .collect();
    pairs.sort();
    pairs
}

const LOCAL: usize = 0;
const REMOTE: usize = 1;

/// Positions in [`Matcher::files`], split by side.
type Sides = [Vec<usize>; 2];

/// A local and a remote position in [`Matcher::files`].
type Pair = (usize, usize);

struct File<'a> {
    side: usize,
    media: &'a SyncMedia,
    /// Comparable form of the path; see [`comparable_path`].
    path: String,
    paired: bool,
}

impl File<'_> {
    /// What identifies the content. The hash of an empty file identifies nothing.
    fn content(&self) -> Option<(i64, &str)> {
        let hash = self.media.hash.as_deref()?;
        (self.media.size > 0).then_some((self.media.size, hash))
    }

    /// Whether both contents are known well enough to say that they are not the same.
    fn differs_from(&self, other: &Self) -> bool {
        let sizes = (self.media.size, other.media.size);
        let hashes = (&self.media.hash, &other.media.hash);
        sizes.0 > 0
            && sizes.1 > 0
            && (sizes.0 != sizes.1 || matches!(hashes, (Some(a), Some(b)) if a != b))
    }

    /// The endings of the path from none to all of it: "", "b.mp4", "a/b.mp4", "/a/b.mp4".
    fn endings(&self) -> Vec<&str> {
        let path = self.path.as_str();
        std::iter::once("")
            .chain(
                path.rmatch_indices('/')
                    .map(|(slash, _)| &path[slash + 1..]),
            )
            .chain(std::iter::once(path))
            .collect()
    }
}

/// Folds what differs between systems for one same file: separators, letter case, and the
/// decomposed accents of macOS. The leading `/` marks the course folder, so a file directly in
/// it is a closer match for another one there than for one in a subfolder.
fn comparable_path(path: &str) -> String {
    let composed: String = path.nfc().collect();
    format!("/{}", composed.replace('\\', "/").to_lowercase())
}

/// Orders by id and drops a repeated id, so that a malformed list cannot pair one id twice.
fn sorted_unique(media: &[SyncMedia]) -> Vec<&SyncMedia> {
    let mut sorted: Vec<&SyncMedia> = media.iter().collect();
    sorted.sort();
    sorted.dedup_by(|a, b| a.media_id == b.media_id);
    sorted
}

struct Matcher<'a> {
    files: Vec<File<'a>>,
    pairs: Vec<Pair>,
}

impl<'a> Matcher<'a> {
    fn new(local: &'a [SyncMedia], remote: &'a [SyncMedia]) -> Self {
        let files = [(LOCAL, local), (REMOTE, remote)]
            .into_iter()
            .flat_map(|(side, media)| {
                sorted_unique(media).into_iter().map(move |media| File {
                    side,
                    media,
                    path: comparable_path(&media.path),
                    paired: false,
                })
            })
            .collect();
        Self {
            files,
            pairs: Vec::new(),
        }
    }

    fn add(&mut self, pairs: Vec<Pair>) {
        for &(local, remote) in &pairs {
            self.files[local].paired = true;
            self.files[remote].paired = true;
        }
        self.pairs.extend(pairs);
    }

    /// Groups files by a key; a file without the key is left out.
    fn group<K: Ord>(
        &self,
        files: impl IntoIterator<Item = usize>,
        key: impl Fn(usize) -> Option<K>,
    ) -> BTreeMap<K, Sides> {
        let mut groups: BTreeMap<K, Sides> = BTreeMap::new();
        for file in files {
            if let Some(key) = key(file) {
                groups.entry(key).or_default()[self.files[file].side].push(file);
            }
        }
        groups
    }

    /// Unpaired files with the same content, when there is at least one on each side.
    fn copies(&self) -> BTreeMap<(i64, &str), Sides> {
        let unpaired = (0..self.files.len()).filter(|&file| !self.files[file].paired);
        let mut groups = self.group(unpaired, |file| self.files[file].content());
        groups.retain(|_, [local, remote]| !local.is_empty() && !remote.is_empty());
        groups
    }

    /// Rule 1.
    fn still_valid(&self, stored: &[MediaPair]) -> Vec<Pair> {
        let mut ids = [BTreeMap::new(), BTreeMap::new()];
        let mut contents = [BTreeSet::new(), BTreeSet::new()];
        for (index, file) in self.files.iter().enumerate() {
            ids[file.side].insert(file.media.media_id.as_str(), index);
            contents[file.side].extend(file.content());
        }
        let is_on = |side: usize, file: &File<'_>| {
            file.content()
                .is_some_and(|content| contents[side].contains(&content))
        };

        let valid: BTreeSet<Pair> = stored
            .iter()
            .filter_map(|pair| {
                let local = *ids[LOCAL].get(pair.local_media_id.as_str())?;
                let remote = *ids[REMOTE].get(pair.remote_media_id.as_str())?;
                Some((local, remote))
            })
            .filter(|&(local, remote)| {
                let (local, remote) = (&self.files[local], &self.files[remote]);
                !(local.differs_from(remote) && (is_on(REMOTE, local) || is_on(LOCAL, remote)))
            })
            .collect();

        let mut uses = vec![0; self.files.len()];
        for &(local, remote) in &valid {
            uses[local] += 1;
            uses[remote] += 1;
        }
        valid
            .into_iter()
            .filter(|&(local, remote)| uses[local] == 1 && uses[remote] == 1)
            .collect()
    }

    /// Rule 2.
    fn by_only_copy(&self) -> Vec<Pair> {
        self.copies().values().filter_map(only_pair).collect()
    }

    /// Rule 3.
    fn by_course_and_path(&self) -> Vec<Pair> {
        let mut shared: BTreeMap<&str, BTreeMap<&str, usize>> = BTreeMap::new();
        for &(local, remote) in &self.pairs {
            *shared
                .entry(self.course(local))
                .or_default()
                .entry(self.course(remote))
                .or_default() += 1;
        }

        let mut found = Vec::new();
        for group in self.copies().values() {
            let preference = CoursePreference::new(self, group, &shared);
            let before = found.len();
            for files in preference.partners() {
                found.extend(self.by_path_ending(&files, |_, _| true));
            }
            // Pairs just found change what is left of the group: the next round looks at it again.
            if found.len() == before {
                found.extend(self.by_path_ending(group, |local, remote| {
                    preference.allows(self.course(local), self.course(remote))
                }));
            }
        }
        found
    }

    /// Pairs the files that are the only ones on each side with an ending, longest ending first.
    ///
    /// Shorter endings only gather more files, so a tie at one length is never settled by a
    /// shorter one. A pair that is not `allowed` stays in the way as a tie would.
    fn by_path_ending(&self, files: &Sides, allowed: impl Fn(usize, usize) -> bool) -> Vec<Pair> {
        let mut open: BTreeMap<usize, Vec<&str>> = files
            .iter()
            .flatten()
            .map(|&file| (file, self.files[file].endings()))
            .collect();
        let longest = open.values().map(Vec::len).max().unwrap_or(0);

        let mut found = Vec::new();
        for length in (0..longest).rev() {
            let groups = self.group(open.keys().copied(), |file| {
                open[&file].get(length).copied()
            });
            for (local, remote) in groups.values().filter_map(only_pair) {
                if allowed(local, remote) {
                    open.remove(&local);
                    open.remove(&remote);
                    found.push((local, remote));
                }
            }
        }
        found
    }

    /// Rule 4.
    fn by_name_and_size(&self) -> Vec<Pair> {
        let copies = self.copies();
        let has_copy = |file: &File<'_>| {
            file.content()
                .is_some_and(|content| copies.contains_key(&content))
        };
        // Files that already have a pair count too: they make the name just as ambiguous.
        self.group(0..self.files.len(), |file| {
            let File { media, path, .. } = &self.files[file];
            let name = path.rsplit('/').next()?;
            (media.size > 0).then_some((media.size, name))
        })
        .values()
        .filter_map(only_pair)
        .filter(|&(local, remote)| {
            let (local, remote) = (&self.files[local], &self.files[remote]);
            !local.paired
                && !remote.paired
                && (local.media.hash.is_none() || remote.media.hash.is_none())
                && !has_copy(local)
                && !has_copy(remote)
        })
        .collect()
    }

    fn course(&self, file: usize) -> &'a str {
        &self.files[file].media.course_id
    }
}

/// The pair of a group with exactly one file on each side.
fn only_pair([local, remote]: &Sides) -> Option<Pair> {
    match (local.as_slice(), remote.as_slice()) {
        (&[local], &[remote]) => Some((local, remote)),
        _ => None,
    }
}

/// Which courses go together, among those that hold copies of one content.
struct CoursePreference<'a> {
    /// Files of each course, by side.
    files: [BTreeMap<&'a str, Vec<usize>>; 2],
    /// Pairs shared by a local and a remote course; absent when there are none.
    shared: BTreeMap<(&'a str, &'a str), usize>,
    /// Most pairs that a course shares with one of the others, and with how many of them.
    best: [BTreeMap<&'a str, (usize, usize)>; 2],
}

impl<'a> CoursePreference<'a> {
    fn new(
        matcher: &Matcher<'a>,
        group: &Sides,
        all_shared: &BTreeMap<&'a str, BTreeMap<&'a str, usize>>,
    ) -> Self {
        let mut this = Self {
            files: [BTreeMap::new(), BTreeMap::new()],
            shared: BTreeMap::new(),
            best: [BTreeMap::new(), BTreeMap::new()],
        };
        for (side, files) in group.iter().enumerate() {
            for &file in files {
                this.files[side]
                    .entry(matcher.course(file))
                    .or_default()
                    .push(file);
            }
        }
        for &local in this.files[LOCAL].keys() {
            for (&remote, &count) in all_shared.get(local).into_iter().flatten() {
                if !this.files[REMOTE].contains_key(remote) {
                    continue;
                }
                this.shared.insert((local, remote), count);
                for (side, course) in [(LOCAL, local), (REMOTE, remote)] {
                    let best = this.best[side].entry(course).or_insert((0, 0));
                    if count > best.0 {
                        *best = (count, 0);
                    }
                    best.1 += usize::from(count == best.0);
                }
            }
        }
        this
    }

    /// Files of each two courses that are the single best choice of each other.
    fn partners(&self) -> impl Iterator<Item = Sides> {
        self.shared
            .iter()
            .filter(|((local, remote), count)| {
                let single_best = Some(&(**count, 1));
                self.best[LOCAL].get(local) == single_best
                    && self.best[REMOTE].get(remote) == single_best
            })
            .map(|((local, remote), _)| {
                [
                    self.files[LOCAL][local].clone(),
                    self.files[REMOTE][remote].clone(),
                ]
            })
    }

    /// Whether neither course shares more pairs with another one than with this one.
    fn allows(&self, local: &str, remote: &str) -> bool {
        let count = self.shared.get(&(local, remote)).copied().unwrap_or(0);
        let best = |side: usize, course| self.best[side].get(course).map_or(0, |best| best.0);
        count == best(LOCAL, local) && count == best(REMOTE, remote)
    }
}
