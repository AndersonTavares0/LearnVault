//! Derivation of the catalog from persisted data.
//!
//! The catalog is a function of what is stored: it reads `media`, the last row of `scan`
//! and the areas of `scan_inaccessible`. It never touches the file system and never writes
//! to the database. The scan (1.3) discovers the files and the rescan policy (1.4) decides
//! availability; this layer only organizes what is already recorded.
//!
//! The hierarchy is derived bottom-up from the persisted paths:
//!
//! - **lesson**: directory that directly contains files;
//! - **module**: parent directory of the lesson;
//! - **course**: parent directory of the module;
//! - **category**: first segment of the path.
//!
//! Levels that do not exist in the library are omitted, instead of synthesizing artificial
//! nodes: in `Category/Course/lesson.mp4` there is no module and the lesson sits directly under
//! the category.
//!
//! The role of each node is decided by the final structure, never by the order in which the files
//! were read: a node that receives files is a lesson, the node that organizes lessons is a module and the one that
//! organizes modules is a course. This way a directory's role does not change because of the name of a
//! neighbouring file.
//!
//! A directory with media inside a lesson — for example `Lesson 1/extras/more.mp4` — is
//! another lesson, nested under the first. Intermediate directories are retained at any depth.
//!
//! No file is discarded for being at another depth — whatever finds no matching node
//! is preserved in `Catalog::loose_files` (library root) or in
//! `CatalogNode::loose_files` (file directly in the category).
//!
//! When the last scan attempt failed, nothing could be verified: the catalog is
//! marked incomplete and all files are flagged as unverified.
//!
//! Each node is identified by the **full relative path**, never by the title: two
//! courses with the same name at different paths remain distinct nodes.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::OptionalExtension;

use crate::db::Database;
use crate::error::Result;
use crate::paths::{KeyMode, is_under_area, relative_path_key};
use crate::scanner::{MediaKind, classify};

/// Availability of a file according to the last scan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Availability {
    /// The file was found in the last scan.
    Available,
    /// The file was known and was not found. The record and the identity
    /// remain valid.
    Missing,
}

/// Durable result of the latest scan attempt for a library.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CatalogScanStatus {
    /// No scan attempt has been recorded.
    NotStarted,
    /// The latest scan failed or could not verify the whole library.
    Incomplete,
    /// The latest scan completed and covered the whole library.
    Complete,
}

impl CatalogScanStatus {
    /// Stable snake_case name shared by the HTTP and desktop catalog contracts.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotStarted => "not_started",
            Self::Incomplete => "incomplete",
            Self::Complete => "complete",
        }
    }
}

/// Role of a node in the catalog hierarchy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NodeRole {
    /// First level under the library root.
    Category,
    /// Set of modules.
    Course,
    /// Set of lessons.
    Module,
    /// Directory that contains the files.
    Lesson,
}

/// File of the catalog.
#[derive(Debug, Clone, PartialEq)]
pub struct CatalogFile {
    /// Stable identity of the file, independent of its location.
    pub media_id: String,
    /// Name of the file, without directories.
    pub name: String,
    /// Full relative path, used as a structural reference.
    pub path: String,
    /// Size in bytes at the last observation.
    pub size: u64,
    /// Modification time of the media in seconds since the Unix epoch at the last observation.
    pub mtime_seconds: i64,
    /// Type derived from the name and the size.
    pub kind: MediaKind,
    /// Availability in the last scan.
    pub availability: Availability,
    /// True when the file is under an area that the last scan could not
    /// verify.
    pub unverified: bool,
    /// Probed playback duration in seconds for audio/video media, when available.
    pub duration_seconds: Option<f64>,
    /// Probed page count for PDF documents, when available.
    pub page_count: Option<i64>,
}

/// Node of the catalog tree.
#[derive(Debug, Clone, PartialEq)]
pub struct CatalogNode {
    /// Displayed title, with numeric prefixes and separators removed.
    pub title: String,
    /// Full relative path that identifies the node.
    pub path: String,
    /// Role of the node in the hierarchy.
    pub role: NodeRole,
    /// Files of the directory. Only nodes with the `Lesson` role fill in this field.
    pub files: Vec<CatalogFile>,
    /// Files without a lesson of their own, such as materials and subtitles with no matching media.
    /// Categories and modules may fill it in.
    pub loose_files: Vec<CatalogFile>,
    /// Child nodes, ordered by path.
    pub children: Vec<CatalogNode>,
}

/// Catalog derived from a library.
#[derive(Debug, Clone, PartialEq)]
pub struct Catalog {
    /// True when the last scan covered the whole library. With no scan
    /// recorded, nothing is pending and the value is true. A failed attempt
    /// leaves the value false.
    pub complete: bool,
    /// Durable result of the latest scan attempt, independent of coverage compatibility.
    pub scan_status: CatalogScanStatus,
    /// Files at the library root, which belong to no category.
    pub loose_files: Vec<CatalogFile>,
    /// Categories, ordered by path.
    pub categories: Vec<CatalogNode>,
}

/// Builds the catalog of a library from the persisted data.
///
/// It deliberately does not receive the library root: without a path, this function has no way to
/// read the disk. It does not write to the database either.
pub fn build_catalog(db: &Database, library_id: &str) -> Result<Catalog> {
    build_catalog_below(db, library_id, 0)
}

/// Like [`build_catalog`], for a library that owns only the part of a source under a folder
/// of `skip` segments (a course root): the tree starts below that folder, so the folders above
/// it never appear. Every file keeps its path relative to the source, which is what media
/// requests use, and its unverified marker is still judged on that path.
pub fn build_catalog_below(db: &Database, library_id: &str, skip: usize) -> Result<Catalog> {
    let mode = KeyMode::for_host();
    let scan = last_scan(db, library_id, mode)?;
    let rows = media_rows(db, library_id)?;

    let mut loose_files = Vec::new();
    let mut nodes: BTreeMap<String, PendingNode> = BTreeMap::new();

    for row in rows {
        let size = u64::try_from(row.size).map_err(|_| crate::error::Error::MediaCorruptSize {
            media_id: row.media_id.clone(),
        })?;
        let name = row
            .relative_path
            .rsplit('/')
            .next()
            .unwrap_or(&row.relative_path)
            .to_owned();
        let file = CatalogFile {
            kind: classify(&name, size),
            media_id: row.media_id,
            name,
            path: row.relative_path.clone(),
            size,
            mtime_seconds: row.mtime,
            availability: availability_of(&row.availability),
            unverified: scan.failed || is_under_unverified(&row.relative_path_key, &scan.areas),
            duration_seconds: row.duration_seconds,
            page_count: row.page_count,
        };

        let mut segments: Vec<&str> = row.relative_path.split('/').collect();
        // The last segment is the file name; the directory is the rest.
        segments.pop();
        // A course root starts below its own folder.
        segments.drain(..skip.min(segments.len()));

        match segments.len() {
            0 => loose_files.push(file),
            1 => {
                let category = ensure_node(&mut nodes, segments[0]);
                category.loose_files.push(file);
            }
            _ => {
                let path = segments.join("/");
                let mut ancestor = path.as_str();
                while let Some((parent, _)) = ancestor.rsplit_once('/') {
                    if nodes.contains_key(parent) {
                        break;
                    }
                    ensure_node(&mut nodes, parent);
                    ancestor = parent;
                }
                ensure_node(&mut nodes, &path).files.push(file);
            }
        }
    }

    loose_files.sort_by(|a, b| natural_cmp(a.path.as_str(), b.path.as_str()));
    let categories = assemble(&mut nodes);
    Ok(Catalog {
        complete: scan.complete,
        scan_status: scan.status,
        loose_files,
        categories,
    })
}

/// Node under construction, before the tree is assembled.
struct PendingNode {
    title: String,
    files: Vec<CatalogFile>,
    loose_files: Vec<CatalogFile>,
}

/// Returns the node for the given path, creating it if it does not exist yet.
///
/// The role of the node is not decided here: it depends on the final structure and is computed
/// when the tree is assembled, in [`role_of`].
fn ensure_node<'a>(
    nodes: &'a mut BTreeMap<String, PendingNode>,
    path: &str,
) -> &'a mut PendingNode {
    nodes.entry(path.to_owned()).or_insert_with(|| PendingNode {
        title: clean_node_title(last_segment(path)),
        files: Vec::new(),
        loose_files: Vec::new(),
    })
}

/// Assembles the tree from the pending nodes, linking each node to the deepest
/// existing ancestor.
fn assemble(nodes: &mut BTreeMap<String, PendingNode>) -> Vec<CatalogNode> {
    let children: BTreeMap<String, Vec<String>> = {
        let keys: Vec<&str> = nodes.keys().map(String::as_str).collect();
        let mut children: BTreeMap<String, Vec<String>> = BTreeMap::new();
        // Missing intermediate paths were inserted while reading the media rows.
        for path in &keys {
            if let Some((parent, _)) = path.rsplit_once('/') {
                children
                    .entry(parent.to_owned())
                    .or_default()
                    .push((*path).to_owned());
            }
        }
        for list in children.values_mut() {
            list.sort_by(|a, b| natural_cmp(a, b));
        }
        children
    };
    let mut roots: Vec<String> = nodes
        .keys()
        .filter(|path| !path.contains('/'))
        .cloned()
        .collect();
    roots.sort_by(|a, b| natural_cmp(a, b));
    roots
        .iter()
        .filter_map(|path| take_node(path, nodes, &children))
        .collect()
}

/// Removes the pending node and returns it with its children already assembled.
fn take_node(
    path: &str,
    nodes: &mut BTreeMap<String, PendingNode>,
    children: &BTreeMap<String, Vec<String>>,
) -> Option<CatalogNode> {
    let pending = nodes.remove(path)?;
    let natural: fn(&CatalogFile, &CatalogFile) -> std::cmp::Ordering =
        |file_a, file_b| natural_cmp(file_a.path.as_str(), file_b.path.as_str());
    let mut files = pending.files;
    files.sort_by(natural);
    let mut loose_files = pending.loose_files;
    loose_files.sort_by(natural);
    let nested: Vec<CatalogNode> = children
        .get(path)
        .map(|list| {
            list.iter()
                .filter_map(|child| take_node(child, nodes, children))
                .collect()
        })
        .unwrap_or_default();
    Some(CatalogNode {
        title: pending.title,
        path: path.to_owned(),
        role: role_of(path, &files, &nested),
        files,
        loose_files,
        children: nested,
    })
}

/// Role of a node, decided by the final structure and never by reading order.
///
/// The first level is always the category. Below it, a node that received files is a
/// lesson, the node that organizes lessons is a module and the one that organizes modules is a course.
fn role_of(path: &str, files: &[CatalogFile], children: &[CatalogNode]) -> NodeRole {
    if !path.contains('/') {
        return NodeRole::Category;
    }
    if !files.is_empty() {
        return NodeRole::Lesson;
    }
    if children.iter().any(|child| child.role == NodeRole::Module) {
        return NodeRole::Course;
    }
    NodeRole::Module
}

/// Compares texts with natural ordering: digit runs are compared numerically,
/// and other runs ignore case and accents. The original spelling breaks ties.
pub fn natural_cmp(left: &str, right: &str) -> std::cmp::Ordering {
    let (mut a, mut b) = (left, right);
    loop {
        match (natural_segment(a), natural_segment(b)) {
            (None, None) => return left.cmp(right),
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some((segment_a, rest_a)), Some((segment_b, rest_b))) => {
                let ordering = compare_natural_segment(segment_a, segment_b);
                if ordering != std::cmp::Ordering::Equal {
                    return ordering;
                }
                a = rest_a;
                b = rest_b;
            }
        }
    }
}

/// First homogeneous run of the string (only digits or no digits) and the rest.
fn natural_segment(input: &str) -> Option<(&str, &str)> {
    if input.is_empty() {
        return None;
    }
    let digit_run = input.as_bytes()[0].is_ascii_digit();
    let end = input
        .char_indices()
        .find(|(_, character)| character.is_ascii_digit() != digit_run)
        .map(|(index, _)| index)
        .unwrap_or(input.len());
    Some((&input[..end], &input[end..]))
}

/// Compares two homogeneous runs, reading pairs of digits as a number.
fn compare_natural_segment(a: &str, b: &str) -> std::cmp::Ordering {
    if a.as_bytes()[0].is_ascii_digit() && b.as_bytes()[0].is_ascii_digit() {
        let number_a = a.trim_start_matches('0');
        let number_b = b.trim_start_matches('0');
        return number_a
            .len()
            .cmp(&number_b.len())
            .then_with(|| number_a.cmp(number_b))
            .then_with(|| a.cmp(b));
    }
    use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
    if a.is_ascii() && b.is_ascii() {
        return a
            .bytes()
            .map(|c| c.to_ascii_lowercase())
            .cmp(b.bytes().map(|c| c.to_ascii_lowercase()));
    }
    a.nfd()
        .filter(|&c| !is_combining_mark(c))
        .flat_map(char::to_lowercase)
        .cmp(
            b.nfd()
                .filter(|&c| !is_combining_mark(c))
                .flat_map(char::to_lowercase),
        )
}

/// Last segment of a relative path.
fn last_segment(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Separators that may surround an ordering number. `|`, the full-width `｜` and long dashes
/// count too ("4. ｜Guia", "02 — Intro").
fn is_separator(character: char) -> bool {
    "._- •\t|｜–—".contains(character)
}

/// Displayed title of a node: without ordering prefixes or leading separators.
///
/// Shared with the course registry, which derives the card's title from the folder name,
/// and with the file lesson, which cleans the file name before stripping the extension.
/// A name made only of numbers and separators ends up empty; the callers fall back to it.
pub fn clean_title(name: &str) -> String {
    if name.chars().all(|c| c.is_ascii_digit() || is_separator(c)) {
        return String::new();
    }
    let mut title = name.trim_start_matches(is_separator);
    let mut first = true;
    while let Some(rest) = strip_ordering_number(title, first) {
        title = rest;
        first = false;
    }
    title.trim().to_owned()
}

/// Rest of the title after its ordering number, or `None` when the number belongs to the title.
///
/// "01 Intro", "1.2 - X", "01.Intro" and "3 Vetores" are ordering. "3D", "2FA", "1984",
/// "2024 - ENEM", "100 Days of Code", "7 dicas" and "3-phase motors" are not. After a `first`
/// prefix, a plain number is part of the title: "01 - 7 Habits".
fn strip_ordering_number(title: &str, first: bool) -> Option<&str> {
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let is_padded = |number: &str| number.len() > 1 && number.starts_with('0');
    let mut end = digits(title);
    let number = &title[..end];
    let padded = is_padded(number);
    if number.is_empty() || (number.len() == 4 && matches!(&number[..2], "19" | "20")) {
        return None;
    }
    // Section numbers such as "1.2" or "01-02" are one prefix; "01.3D" and "01-100 Days" are not.
    while let Some(next) = title[end..].strip_prefix(['.', '-', '_']) {
        let length = digits(next);
        let part = &next[..length];
        if part.is_empty()
            || (length > 2 && !is_padded(part))
            || !next[length..].starts_with(is_separator)
        {
            break;
        }
        end += 1 + length;
    }
    let after = &title[end..];
    let rest = after.trim_start_matches(is_separator);
    let separator = &after[..after.len() - rest.len()];
    let lowercase = rest.starts_with(char::is_lowercase);
    let ordering = if padded {
        true
    } else if separator.trim().is_empty() {
        first && !separator.is_empty() && number.len() < 3 && !lowercase
    } else if separator == "-" {
        // Compound words: "3-phase motors", but not the slug "1-intro".
        first && !(lowercase && rest.contains(' '))
    } else {
        // Decimals: "3.5mm audio".
        separator != "." || !rest.starts_with(|c: char| c.is_ascii_digit())
    };
    ordering.then_some(rest)
}

/// Displayed title of a catalog node or lesson: if the cleanup would remove all the
/// characters (as with folders or files named "01" or "2024"), it keeps the number.
pub fn clean_node_title(name: &str) -> String {
    let cleaned = crate::titles::presentable(&clean_title(name));
    if cleaned.is_empty() {
        let trimmed = name.trim();
        let fallback = trimmed
            .trim_end_matches(|character: char| "._- •\t".contains(character))
            .trim();
        if fallback.is_empty() {
            trimmed.to_owned()
        } else {
            fallback.to_owned()
        }
    } else {
        cleaned
    }
}

/// Lesson title derived from a file: without extension and without ordering prefix.
fn file_lesson_title(name: &str) -> String {
    let stem = match name.rfind('.') {
        Some(index) if index > 0 => &name[..index],
        _ => name,
    };
    clean_node_title(stem)
}

/// Recomposes courses and modules: media files directly in the directory become lessons,
/// accompanied by subtitles with the same base name. Materials and subtitles with no matching
/// media remain available in `loose_files`.
///
/// A directory with distinct numbered videos is also a module. Unnumbered alternatives
/// and variants with the same number stay together as a directory lesson.
pub fn course_file_lessons(node: CatalogNode) -> CatalogNode {
    let CatalogNode {
        title,
        path,
        role,
        mut files,
        mut loose_files,
        children,
    } = node;
    let mut children: Vec<_> = children.into_iter().map(course_file_lessons).collect();
    // Lessons of one module often repeat the course name; module and course titles keep theirs.
    if children.iter().all(|child| child.role == NodeRole::Lesson) {
        let mut titles: Vec<String> = children.iter().map(|child| child.title.clone()).collect();
        crate::titles::strip_shared_prefix(&mut titles);
        for (child, title) in children.iter_mut().zip(titles) {
            child.title = title;
        }
    }
    if role == NodeRole::Lesson && has_numbered_lessons(&files) {
        loose_files.append(&mut files);
    }
    let (has_media, loose) = promote_loose_media_to_lessons(loose_files, &mut children);

    CatalogNode {
        title,
        path,
        role: if has_media { NodeRole::Module } else { role },
        files,
        loose_files: loose,
        children,
    }
}

fn has_numbered_lessons(files: &[CatalogFile]) -> bool {
    let mut sequence = std::collections::BTreeSet::new();
    for file in files.iter().filter(|file| file.kind == MediaKind::Media) {
        let stem = file_stem(&file.name);
        let prefix = dotted_numbered_prefix(stem)
            .or_else(|| {
                let end = stem.find([' ', '_', '-', '.'])?;
                let prefix = &stem[..end];
                (prefix.ends_with(|c: char| c.is_ascii_digit())
                    && prefix.bytes().all(|byte| byte.is_ascii_alphanumeric()))
                .then_some(prefix)
            })
            .or_else(|| word_number(stem));
        let Some(prefix) = prefix else {
            return false;
        };
        if !sequence.insert(prefix.to_ascii_lowercase()) {
            return false;
        }
    }
    sequence.len() > 1
}

/// Number of `Aula 01`, `Lesson 1 - Intro` or a bare `1`. The word is left out of the result, so
/// different words with the same number (`Aula 01`, `Resumo 01`) stay together.
fn word_number(stem: &str) -> Option<&str> {
    let separators = [' ', '_', '-', '.'];
    let start = stem.find(|c: char| c.is_ascii_digit())?;
    let word = stem[..start].trim_end_matches(separators);
    let digits = &stem[start..];
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    let ends_number = digits[end..].is_empty() || digits[end..].starts_with(separators);
    (!word.contains(separators) && ends_number).then_some(&digits[..end])
}

/// Dotted numeric prefixes need a title separator so generic names such as `0.1.mp4` stay files.
fn dotted_numbered_prefix(stem: &str) -> Option<&str> {
    let boundary = stem.find([' ', '_', '-'])?;
    let prefix = &stem[..boundary];
    (prefix.contains('.')
        && prefix
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit())))
    .then_some(prefix)
}

fn promote_loose_media_to_lessons(
    loose_files: Vec<CatalogFile>,
    children: &mut Vec<CatalogNode>,
) -> (bool, Vec<CatalogFile>) {
    let mut media = Vec::new();
    let mut loose = Vec::new();
    for file in loose_files {
        if file.kind == MediaKind::Media {
            media.push(file);
        } else {
            loose.push(file);
        }
    }

    if media.is_empty() {
        return (false, loose);
    }

    let mut media_by_stem = HashMap::with_capacity(media.len());
    for (index, file) in media.iter().enumerate() {
        media_by_stem.entry(file_stem(&file.name)).or_insert(index);
    }
    let mut subtitles = vec![Vec::new(); media.len()];
    let mut remaining = Vec::with_capacity(loose.len());
    for candidate in loose {
        let media_index = (candidate.kind == MediaKind::Subtitle)
            .then(|| subtitle_media_index(file_stem(&candidate.name), &media_by_stem))
            .flatten();
        if let Some(index) = media_index {
            subtitles[index].push(candidate);
        } else {
            remaining.push(candidate);
        }
    }

    for (index, file) in media.into_iter().enumerate() {
        let mut lesson_files = Vec::with_capacity(1 + subtitles[index].len());
        lesson_files.push(file);
        lesson_files.extend(std::mem::take(&mut subtitles[index]));
        let media_file = &lesson_files[0];
        children.push(CatalogNode {
            title: file_lesson_title(&media_file.name),
            path: media_file.path.clone(),
            role: NodeRole::Lesson,
            files: lesson_files,
            loose_files: Vec::new(),
            children: Vec::new(),
        });
    }
    children.sort_by(|left, right| natural_cmp(&left.path, &right.path));
    (true, remaining)
}

fn subtitle_media_index(
    subtitle_stem: &str,
    media_by_stem: &HashMap<&str, usize>,
) -> Option<usize> {
    let mut match_index = media_by_stem.get(subtitle_stem).copied();
    for (index, _) in subtitle_stem.match_indices('.') {
        let media_stem = &subtitle_stem[..index];
        if subtitle_belongs_to(media_stem, subtitle_stem)
            && let Some(candidate_index) = media_by_stem.get(media_stem)
        {
            match_index =
                Some(match_index.map_or(*candidate_index, |current| current.min(*candidate_index)));
        }
    }
    match_index
}

/// Prepares the subtree and files of a course for uniform presentation:
/// 1. Converts media files at the course root into first-level lessons.
/// 2. Associates matching subtitles with those lessons.
/// 3. Preserves materials at the root in `loose_files`.
/// 4. Recursively applies `course_file_lessons` to all categories and modules.
/// 5. Returns the lessons and modules naturally ordered and the remaining materials.
pub fn shape_course_catalog(catalog: Catalog) -> (Vec<CatalogNode>, Vec<CatalogFile>) {
    let mut children: Vec<CatalogNode> = catalog
        .categories
        .into_iter()
        .map(course_file_lessons)
        .collect();

    let (_, loose) = promote_loose_media_to_lessons(catalog.loose_files, &mut children);
    (children, loose)
}

fn file_stem(name: &str) -> &str {
    name.rsplit_once('.').map_or(name, |(stem, _)| stem)
}

/// Owning lesson metadata for a subtitle file of a course.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubtitleLessonOwner {
    /// Media identity of the lesson that owns the subtitle.
    pub media_id: String,
    /// Relative path of the owning lesson media inside the course.
    pub path: String,
    /// Cleaned lesson title derived from the owning media file name.
    pub title: String,
}

/// Maps subtitle and generated-track media identities to the lesson that owns them in a course.
///
/// The catalog is shaped exactly like the reader's: courses with a remote root prefix start
/// below that prefix, and subtitles stay with the lesson they belong to. A lesson maps its
/// subtitles only when it has an available media file that was not explicitly removed; a
/// lesson without a playable owner omits all of its subtitle mappings.
pub fn subtitle_lesson_owners(
    db: &Database,
    course_id: &str,
) -> Result<HashMap<String, SubtitleLessonOwner>> {
    let prefix: Option<String> = db
        .connection()
        .query_row(
            "SELECT prefix FROM library_root WHERE library_id = ?1",
            [course_id],
            |row| row.get(0),
        )
        .optional()?;
    let skip = prefix
        .as_deref()
        .map_or(0, |prefix| prefix.split('/').count());
    let removed: HashSet<String> = {
        let mut statement = db
            .connection()
            .prepare("SELECT media_id FROM media_removal WHERE library_id = ?1")?;
        let rows = statement.query_map([course_id], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let generated: HashSet<String> = {
        let mut statement = db
            .connection()
            .prepare("SELECT media_id FROM generated_subtitle")?;
        let rows = statement.query_map([], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let (nodes, _) = shape_course_catalog(build_catalog_below(db, course_id, skip)?);
    let mut owners = HashMap::new();
    collect_subtitle_lesson_owners(nodes, &removed, &generated, &mut owners);
    Ok(owners)
}

fn collect_subtitle_lesson_owners(
    nodes: Vec<CatalogNode>,
    removed: &HashSet<String>,
    generated: &HashSet<String>,
    owners: &mut HashMap<String, SubtitleLessonOwner>,
) {
    for node in nodes {
        if node.role == NodeRole::Lesson {
            let media: Vec<&CatalogFile> = node
                .files
                .iter()
                .chain(&node.loose_files)
                .filter(|file| {
                    file.kind == MediaKind::Media
                        && file.availability == Availability::Available
                        && !removed.contains(&file.media_id)
                })
                .collect();
            let mut media_by_stem = HashMap::with_capacity(media.len());
            for (index, file) in media.iter().enumerate() {
                media_by_stem.entry(file_stem(&file.name)).or_insert(index);
                if generated.contains(&file.media_id) {
                    owners.insert(
                        file.media_id.clone(),
                        SubtitleLessonOwner {
                            media_id: file.media_id.clone(),
                            path: file.path.clone(),
                            title: file_lesson_title(&file.name),
                        },
                    );
                }
            }
            if !media.is_empty() {
                for file in node.files.iter().chain(&node.loose_files) {
                    if file.kind != MediaKind::Subtitle {
                        continue;
                    }
                    let Some(index) = subtitle_media_index(file_stem(&file.name), &media_by_stem)
                    else {
                        continue;
                    };
                    let owner = media[index];
                    owners.insert(
                        file.media_id.clone(),
                        SubtitleLessonOwner {
                            media_id: owner.media_id.clone(),
                            path: owner.path.clone(),
                            title: file_lesson_title(&owner.name),
                        },
                    );
                }
            }
        }
        collect_subtitle_lesson_owners(node.children, removed, generated, owners);
    }
}

/// Sidecar subtitles share the media stem, optionally followed by a language tag.
///
/// It accepts `lesson.srt` and `lesson.pt-BR.vtt`; a suffix is a language only when its
/// first segment is two or three letters and every later segment is a short region or
/// script. So `lesson.notes.srt` stays a loose material instead of becoming a caption.
fn subtitle_belongs_to(media_stem: &str, subtitle_stem: &str) -> bool {
    if subtitle_stem == media_stem {
        return true;
    }
    let Some(tag) = subtitle_stem
        .strip_prefix(media_stem)
        .and_then(|rest| rest.strip_prefix('.'))
    else {
        return false;
    };
    let tag = tag.trim();
    let mut parts = tag.split(['-', '_']);
    let Some(primary) = parts.next() else {
        return false;
    };
    (2..=3).contains(&primary.len())
        && primary.bytes().all(|byte| byte.is_ascii_alphabetic())
        && parts.all(|part| {
            (2..=4).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
}

/// Converts the state stored in `media.availability`.
///
/// Shared with explicit removal, which reports availability in the impact.
pub(crate) fn availability_of(stored: &str) -> Availability {
    if stored == "missing" {
        Availability::Missing
    } else {
        Availability::Available
    }
}

/// Tells whether a path key is under some unverified area.
fn is_under_unverified(key: &str, areas: &[String]) -> bool {
    areas.iter().any(|area| is_under_area(key, area))
}

#[cfg(test)]
mod shaping_tests {
    use super::{
        Availability, Catalog, CatalogFile, CatalogScanStatus, NodeRole, shape_course_catalog,
    };
    use crate::scanner::MediaKind;

    fn file(name: &str, kind: MediaKind) -> CatalogFile {
        CatalogFile {
            media_id: name.to_owned(),
            name: name.to_owned(),
            path: name.to_owned(),
            size: 1,
            mtime_seconds: 0,
            kind,
            availability: Availability::Available,
            unverified: false,
            duration_seconds: None,
            page_count: None,
        }
    }

    fn catalog(loose_files: Vec<CatalogFile>) -> Catalog {
        Catalog {
            complete: true,
            scan_status: CatalogScanStatus::NotStarted,
            loose_files,
            categories: Vec::new(),
        }
    }

    #[test]
    fn sidecars_attach_in_input_order_and_unmatched_files_stay_loose() {
        let (lessons, loose) = shape_course_catalog(catalog(vec![
            file("lesson.mp4", MediaKind::Media),
            file("lesson.pt-BR.vtt", MediaKind::Subtitle),
            file("lesson.en.srt", MediaKind::Subtitle),
            file("handout.pdf", MediaKind::Material),
            file("other.srt", MediaKind::Subtitle),
        ]));

        assert_eq!(lessons.len(), 1);
        assert_eq!(lessons[0].role, NodeRole::Lesson);
        assert_eq!(
            lessons[0]
                .files
                .iter()
                .map(|file| file.name.as_str())
                .collect::<Vec<_>>(),
            ["lesson.mp4", "lesson.pt-BR.vtt", "lesson.en.srt"]
        );
        assert_eq!(
            loose
                .iter()
                .map(|file| file.name.as_str())
                .collect::<Vec<_>>(),
            ["handout.pdf", "other.srt"]
        );
    }

    #[test]
    fn overlapping_media_stems_keep_the_first_matching_lesson() {
        let (lessons, loose) = shape_course_catalog(catalog(vec![
            file("lesson.mp4", MediaKind::Media),
            file("lesson.en.mp4", MediaKind::Media),
            file("lesson.en.srt", MediaKind::Subtitle),
        ]));

        let lesson = lessons
            .iter()
            .find(|lesson| lesson.path == "lesson.mp4")
            .unwrap();
        assert_eq!(lesson.files.len(), 2);
        assert!(loose.is_empty());
    }
}

/// `media` row needed to assemble the catalog.
struct MediaRow {
    media_id: String,
    relative_path: String,
    relative_path_key: String,
    size: i64,
    mtime: i64,
    availability: String,
    duration_seconds: Option<f64>,
    page_count: Option<i64>,
}

/// State of the last scan recorded for the library.
struct LastScan {
    /// True when the scan covered the whole library.
    complete: bool,
    /// True when the last attempt failed: nothing could be verified.
    failed: bool,
    status: CatalogScanStatus,
    /// Areas the scan could not verify, already normalized.
    areas: Vec<String>,
}

/// Reads the last scan of the library and the areas it could not verify.
fn last_scan(db: &Database, library_id: &str, mode: KeyMode) -> Result<LastScan> {
    let connection = db.connection();
    let (scan_id, complete, status) = {
        let mut statement = connection.prepare(
            "SELECT scan_id, complete, status FROM scan WHERE library_id = ?1 ORDER BY scan_id DESC LIMIT 1",
        )?;
        let mut rows = statement.query([library_id])?;
        match rows.next()? {
            Some(row) => (
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ),
            None => {
                return Ok(LastScan {
                    complete: true,
                    failed: false,
                    status: CatalogScanStatus::NotStarted,
                    areas: Vec::new(),
                });
            }
        }
    };

    let mut statement = connection.prepare(
        "SELECT relative_path FROM scan_inaccessible WHERE scan_id = ?1 ORDER BY relative_path",
    )?;
    let stored = statement
        .query_map([scan_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    let mut areas = Vec::new();
    for path in stored {
        if let Ok(key) = relative_path_key(&path, mode) {
            areas.push(key);
        }
    }
    Ok(LastScan {
        complete: complete != 0,
        failed: status == "failed",
        status: if status == "completed" && complete != 0 {
            CatalogScanStatus::Complete
        } else {
            CatalogScanStatus::Incomplete
        },
        areas,
    })
}

/// Reads the library's media rows, already ordered by path key.
///
/// Explicitly removed media are left out: the removal takes the item out of the catalog
/// without deleting the row, and so it is filtered here, on read, instead of being a state of the
/// row itself.
fn media_rows(db: &Database, library_id: &str) -> Result<Vec<MediaRow>> {
    let mut statement = db.connection().prepare(
        "SELECT media_id, relative_path, relative_path_key, size, mtime, availability,
                duration_seconds, page_count
         FROM media
         WHERE library_id = ?1
           AND NOT EXISTS (SELECT 1
                             FROM media_removal r
                            WHERE r.library_id = media.library_id
                              AND r.media_id = media.media_id)
         ORDER BY relative_path_key",
    )?;
    let rows = statement.query_map([library_id], |row| {
        Ok(MediaRow {
            media_id: row.get(0)?,
            relative_path: row.get(1)?,
            relative_path_key: row.get(2)?,
            size: row.get(3)?,
            mtime: row.get(4)?,
            availability: row.get(5)?,
            duration_seconds: row.get(6)?,
            page_count: row.get(7)?,
        })
    })?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

#[cfg(test)]
mod title_tests {
    use super::{clean_node_title, clean_title};

    #[test]
    fn ordering_separators_from_real_course_folders_are_removed() {
        assert_eq!(clean_title("4. ｜Gere o seu Guia"), "Gere o seu Guia");
        assert_eq!(clean_title("7. ｜ Simulados ENEM"), "Simulados ENEM");
        assert_eq!(clean_title("02 — Introdução"), "Introdução");
        assert_eq!(clean_title("03 | Vetores"), "Vetores");
        // A code before the separator is part of the name and stays.
        assert_eq!(
            clean_title("A01｜Introdução à Cinemática"),
            "A01｜Introdução à Cinemática"
        );
        assert_eq!(clean_node_title("｜"), "｜");
    }

    #[test]
    fn ordering_numbers_are_removed() {
        for (name, title) in [
            ("01 Intro", "Intro"),
            ("1.2 - X", "X"),
            ("1.2 X", "X"),
            ("01.Intro", "Intro"),
            ("01_Intro", "Intro"),
            ("1-intro", "intro"),
            ("1-Introdução ao curso", "Introdução ao curso"),
            ("3 Vetores", "Vetores"),
            ("01 intro", "intro"),
            ("01Intro", "Intro"),
            ("001 Intro", "Intro"),
            ("100 - Intro", "Intro"),
            ("01 - 02 - Intro", "Intro"),
            ("01-02 Intro", "Intro"),
            ("- 1. Intro", "Intro"),
        ] {
            assert_eq!(clean_title(name), title, "{name}");
        }
    }

    #[test]
    fn numbers_that_belong_to_the_title_are_kept() {
        for name in [
            "3D Modelling",
            "2FA",
            "7zip",
            "1º Ano",
            "100% Python",
            "100 Days of Code",
            "365 dias",
            "1984 George Orwell",
            "2024 - ENEM",
            "2024.1 - Cálculo",
            "2024-01-15 Aula",
            "7 dicas de estudo",
            "3-phase motors",
            "3.5mm audio",
        ] {
            assert_eq!(clean_node_title(name), name);
            assert_eq!(clean_node_title(&format!("01 - {name}")), name);
            assert_eq!(clean_node_title(&format!("1. {name}")), name);
        }
        assert_eq!(clean_node_title("1984"), "1984");
        assert_eq!(clean_title("01.3D Modelling"), "3D Modelling");
        assert_eq!(clean_title("01 - 7 Habits"), "7 Habits");
        assert_eq!(clean_title("01-100 Days"), "100 Days");
    }

    #[test]
    fn names_with_only_numbers_keep_falling_back_to_the_number() {
        for name in ["01", "2024", "1.2"] {
            assert_eq!(clean_title(name), "");
            assert_eq!(clean_node_title(name), name);
        }
        assert_eq!(clean_node_title("2024 -"), "2024");
    }
}
