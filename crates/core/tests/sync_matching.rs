//! Pairing of local and remote media (ADR 0007): a wrong pair is worse than a missing one.

use std::collections::BTreeSet;

use learnvault_core::{MediaPair, SyncMedia, match_media};

/// A file `course/path` with that same text as its id. The size follows from the content.
fn file(id: &str, content: &str) -> SyncMedia {
    let (course_id, path) = id.split_once('/').unwrap();
    SyncMedia {
        media_id: id.to_owned(),
        course_id: course_id.to_owned(),
        path: path.to_owned(),
        size: 100 + content.bytes().map(i64::from).sum::<i64>(),
        hash: Some(content.to_owned()),
    }
}

/// The same, with a content that was never hashed.
fn unhashed(id: &str, content: &str) -> SyncMedia {
    SyncMedia {
        hash: None,
        ..file(id, content)
    }
}

fn pair(local: &str, remote: &str) -> MediaPair {
    MediaPair {
        local_media_id: local.to_owned(),
        remote_media_id: remote.to_owned(),
    }
}

#[track_caller]
fn check(
    local: &[SyncMedia],
    remote: &[SyncMedia],
    stored: &[(&str, &str)],
    expected: &[(&str, &str)],
) {
    let pairs = |list: &[(&str, &str)]| -> Vec<MediaPair> {
        list.iter().map(|(a, b)| pair(a, b)).collect()
    };
    let mut expected = pairs(expected);
    expected.sort();
    assert_eq!(match_media(local, remote, &pairs(stored)), expected);
}

#[test]
fn the_only_copy_on_each_side_matches_whatever_its_name_or_course() {
    check(
        &[file("a/1.mp4", "x"), file("a/2.mp4", "y")],
        &[file("s/renamed.mp4", "x"), file("t/2.mp4", "y")],
        &[],
        &[("a/1.mp4", "s/renamed.mp4"), ("a/2.mp4", "t/2.mp4")],
    );
}

#[test]
fn a_file_on_one_side_only_or_with_another_content_stays_unmatched() {
    check(&[file("a/1.mp4", "x")], &[], &[], &[]);
    check(&[], &[file("s/1.mp4", "x")], &[], &[]);
    // "ad" and "bc" have the same size and the same name, and still are two files.
    check(&[file("a/1.mp4", "ad")], &[file("s/1.mp4", "bc")], &[], &[]);
}

#[test]
fn copies_in_one_course_follow_the_longest_path_ending() {
    let local = [
        file("a/intro.mp4", "x"),
        file("a/m1/intro.mp4", "x"),
        file("a/m2/intro.mp4", "x"),
    ];
    let remote = [
        file("s/intro.mp4", "x"),
        file("s/m1/intro.mp4", "x"),
        file("s/m2/intro.mp4", "x"),
    ];
    check(
        &local,
        &remote,
        &[],
        &[
            ("a/intro.mp4", "s/intro.mp4"),
            ("a/m1/intro.mp4", "s/m1/intro.mp4"),
            ("a/m2/intro.mp4", "s/m2/intro.mp4"),
        ],
    );
    // One copy here, several there: the same place in the course wins.
    check(&local[..1], &remote, &[], &[("a/intro.mp4", "s/intro.mp4")]);
    check(
        &local[1..2],
        &remote,
        &[],
        &[("a/m1/intro.mp4", "s/m1/intro.mp4")],
    );
}

#[test]
fn copies_in_two_courses_follow_the_course_before_the_path() {
    // The paths alone would cross the courses.
    check(
        &[
            file("a/one.mp4", "1"),
            file("b/two.mp4", "2"),
            file("a/x/intro.mp4", "i"),
            file("b/y/intro.mp4", "i"),
        ],
        &[
            file("s/one.mp4", "1"),
            file("t/two.mp4", "2"),
            file("s/y/intro.mp4", "i"),
            file("t/x/intro.mp4", "i"),
        ],
        &[],
        &[
            ("a/one.mp4", "s/one.mp4"),
            ("b/two.mp4", "t/two.mp4"),
            ("a/x/intro.mp4", "s/y/intro.mp4"),
            ("b/y/intro.mp4", "t/x/intro.mp4"),
        ],
    );
}

#[test]
fn the_course_with_more_shared_pairs_wins_and_an_equal_share_falls_to_the_path() {
    let mut local = vec![
        file("a/1.mp4", "1"),
        file("a/2.mp4", "2"),
        file("a/3.mp4", "3"),
        file("a/m/intro.mp4", "i"),
    ];
    let mut remote = vec![
        file("s/1.mp4", "1"),
        file("t/2.mp4", "2"),
        file("t/3.mp4", "3"),
        file("s/m/intro.mp4", "i"),
        file("t/intro.mp4", "i"),
    ];
    let intro = |local: &[SyncMedia], remote: &[SyncMedia]| {
        match_media(local, remote, &[])
            .into_iter()
            .find(|pair| pair.local_media_id == "a/m/intro.mp4")
            .map(|pair| pair.remote_media_id)
    };
    assert_eq!(intro(&local, &remote).as_deref(), Some("t/intro.mp4"));

    local.push(file("a/4.mp4", "4"));
    remote.push(file("s/4.mp4", "4"));
    assert_eq!(intro(&local, &remote).as_deref(), Some("s/m/intro.mp4"));
}

#[test]
fn a_tie_stays_unmatched_and_never_falls_back_to_a_worse_course() {
    // Nothing tells the two remote copies apart.
    check(
        &[file("a/intro.mp4", "i")],
        &[file("s/intro.mp4", "i"), file("t/intro.mp4", "i")],
        &[],
        &[],
    );
    // Both local copies belong with "s". The one in "t" has the better path, not the better course.
    check(
        &[
            file("a/1.mp4", "1"),
            file("a/x/intro.mp4", "i"),
            file("a/y/intro.mp4", "i"),
        ],
        &[
            file("s/1.mp4", "1"),
            file("s/intro.mp4", "i"),
            file("t/x/intro.mp4", "i"),
        ],
        &[],
        &[("a/1.mp4", "s/1.mp4")],
    );
}

#[test]
fn a_settled_copy_settles_the_one_left() {
    check(
        &[file("a/m/intro.mp4", "i"), file("a/old name.mp4", "i")],
        &[file("s/m/intro.mp4", "i"), file("s/new name.mp4", "i")],
        &[],
        &[
            ("a/m/intro.mp4", "s/m/intro.mp4"),
            ("a/old name.mp4", "s/new name.mp4"),
        ],
    );
}

#[test]
fn a_missing_hash_needs_a_unique_name_and_size() {
    let expected = [("a/1.mp4", "s/m/1.mp4")];
    let (local, remote) = (file("a/1.mp4", "x"), file("s/m/1.mp4", "x"));
    let (local_unhashed, remote_unhashed) = (unhashed("a/1.mp4", "x"), unhashed("s/m/1.mp4", "x"));
    check(
        std::slice::from_ref(&local_unhashed),
        &[remote],
        &[],
        &expected,
    );
    check(
        &[local],
        std::slice::from_ref(&remote_unhashed),
        &[],
        &expected,
    );
    check(
        std::slice::from_ref(&local_unhashed),
        std::slice::from_ref(&remote_unhashed),
        &[],
        &expected,
    );

    // Another size, another name, or a second file with both.
    let one = [local_unhashed];
    check(&one, &[unhashed("s/1.mp4", "y")], &[], &[]);
    check(&one, &[unhashed("s/2.mp4", "x")], &[], &[]);
    let two = [remote_unhashed, unhashed("s/n/1.mp4", "x")];
    check(&one, &two, &[], &[]);
    check(
        &[one[0].clone(), unhashed("b/1.mp4", "x")],
        &two[..1],
        &[],
        &[],
    );
}

#[test]
fn a_missing_hash_never_takes_a_file_that_has_a_copy_by_hash() {
    // The only candidate by name is paired by content.
    check(
        &[file("a/moved.mp4", "x"), unhashed("a/1.mp4", "x")],
        &[file("s/1.mp4", "x")],
        &[],
        &[("a/moved.mp4", "s/1.mp4")],
    );
    // It is not paired only because two copies are tied for it.
    check(
        &[
            file("a/x.mp4", "x"),
            file("a/y.mp4", "x"),
            unhashed("a/1.mp4", "x"),
        ],
        &[file("s/1.mp4", "x")],
        &[],
        &[],
    );
    // A second file with the name and size counts even after it got its pair.
    check(
        &[file("a/1.mp4", "x"), unhashed("b/1.mp4", "x")],
        &[file("s/1.mp4", "x"), unhashed("t/1.mp4", "x")],
        &[],
        &[("a/1.mp4", "s/1.mp4")],
    );
}

#[test]
fn empty_files_never_form_a_pair_but_keep_a_stored_one() {
    let empty = |id| SyncMedia {
        size: 0,
        ..file(id, "empty")
    };
    let unknown = |id| SyncMedia {
        size: 0,
        ..unhashed(id, "")
    };
    check(&[empty("a/1.pdf")], &[empty("s/1.pdf")], &[], &[]);
    check(&[unknown("a/1.pdf")], &[unknown("s/1.pdf")], &[], &[]);

    // A download that broke says nothing about the lesson, even if a copy exists elsewhere.
    let stored = [("a/1.pdf", "s/1.pdf")];
    check(
        &[empty("a/1.pdf"), file("a/2.pdf", "x")],
        &[file("s/1.pdf", "x"), empty("s/3.pdf")],
        &stored,
        &stored,
    );
}

#[test]
fn a_stored_pair_survives_a_change_and_a_better_candidate() {
    let stored = [("a/1.mp4", "s/1.mp4")];
    check(
        &[file("a/1.mp4", "new cut")],
        &[file("s/1.mp4", "x")],
        &stored,
        &stored,
    );
    check(
        &[file("a/1.mp4", "x")],
        &[file("s/1.mp4", "x"), file("t/1.mp4", "x")],
        &stored,
        &stored,
    );
    // The size alone does not tell which file a hash-less one became.
    check(
        &[unhashed("a/1.mp4", "x")],
        &[file("s/1.mp4", "y"), file("s/2.mp4", "z")],
        &stored,
        &stored,
    );
}

#[test]
fn a_stored_pair_is_dropped_when_a_side_is_gone() {
    let stored = [("a/1.mp4", "s/1.mp4")];
    check(&[file("a/1.mp4", "x")], &[], &stored, &[]);
    check(&[], &[file("s/1.mp4", "x")], &stored, &[]);
    check(
        &[file("a/1.mp4", "x")],
        &[file("s/new.mp4", "x")],
        &stored,
        &[("a/1.mp4", "s/new.mp4")],
    );
}

#[test]
fn stored_pairs_follow_files_that_traded_places() {
    // The server renumbered its lessons: each path now holds another file.
    check(
        &[file("a/1.mp4", "x"), file("a/2.mp4", "y")],
        &[file("s/1.mp4", "y"), file("s/2.mp4", "x")],
        &[("a/1.mp4", "s/1.mp4"), ("a/2.mp4", "s/2.mp4")],
        &[("a/1.mp4", "s/2.mp4"), ("a/2.mp4", "s/1.mp4")],
    );
    // One known hash is enough when the sizes prove that the contents differ.
    check(
        &[file("a/1.mp4", "x")],
        &[unhashed("s/1.mp4", "y"), file("s/2.mp4", "x")],
        &[("a/1.mp4", "s/1.mp4")],
        &[("a/1.mp4", "s/2.mp4")],
    );
    // The file became a copy of a lesson that has its own pair: it is no longer the old one.
    check(
        &[file("a/1.mp4", "y"), file("a/2.mp4", "y")],
        &[file("s/1.mp4", "x"), file("s/2.mp4", "y")],
        &[("a/1.mp4", "s/1.mp4"), ("a/2.mp4", "s/2.mp4")],
        &[("a/2.mp4", "s/2.mp4")],
    );
}

#[test]
fn stored_pairs_that_share_a_file_are_decided_again() {
    let local = [file("a/1.mp4", "x"), file("a/2.mp4", "y")];
    let remote = [file("s/1.mp4", "x"), file("s/2.mp4", "new cut")];
    check(
        &local,
        &remote,
        &[("a/1.mp4", "s/1.mp4"), ("a/1.mp4", "s/2.mp4")],
        &[("a/1.mp4", "s/1.mp4")],
    );
    // A repeated pair is not a conflict, and neither is one whose other file is gone.
    let kept = ("a/2.mp4", "s/2.mp4");
    check(
        &local[1..],
        &remote[1..],
        &[kept, kept, ("a/2.mp4", "s/gone.mp4")],
        &[kept],
    );
}

#[test]
fn names_match_across_systems() {
    // Windows separators and case against the decomposed accents of macOS.
    check(
        &[
            unhashed("a/M\u{f3}dulo 1\\AULA \u{c9}.MP4", "x"),
            file("a/M\u{d3}DULO 2\\intro.mp4", "i"),
            file("a/m\u{f3}dulo 3\\intro.mp4", "i"),
        ],
        &[
            unhashed("s/outro/aula e\u{301}.mp4", "x"),
            file("s/mo\u{301}dulo 2/Intro.mp4", "i"),
            file("s/Mo\u{301}dulo 3/Intro.mp4", "i"),
        ],
        &[],
        &[
            (
                "a/M\u{f3}dulo 1\\AULA \u{c9}.MP4",
                "s/outro/aula e\u{301}.mp4",
            ),
            ("a/M\u{d3}DULO 2\\intro.mp4", "s/mo\u{301}dulo 2/Intro.mp4"),
            ("a/m\u{f3}dulo 3\\intro.mp4", "s/Mo\u{301}dulo 3/Intro.mp4"),
        ],
    );
    // Linux allows both names in one folder. Accents always tell two names apart.
    check(
        &[unhashed("a/1.mp4", "x"), unhashed("a/1.MP4", "x")],
        &[unhashed("s/1.mp4", "x")],
        &[],
        &[],
    );
    check(
        &[unhashed("a/avo\u{301}.mp4", "x")],
        &[unhashed("s/avo\u{302}.mp4", "x")],
        &[],
        &[],
    );
}

/// Small fixed-seed generator (SplitMix64).
struct Random(u64);

impl Random {
    fn below(&mut self, limit: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (value ^ (value >> 31)) % limit
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for index in (1..items.len()).rev() {
            items.swap(index, self.below(index as u64 + 1) as usize);
        }
    }
}

#[test]
fn generated_libraries_keep_every_invariant() {
    let mut random = Random(831);
    let mut matched = 0;
    for _ in 0..3_000 {
        let mut side = |name: &str| -> Vec<SyncMedia> {
            (0..random.below(9))
                .map(|index| {
                    // Few values for everything, so that copies, ties and changes are common.
                    let content = random.below(5) as i64;
                    SyncMedia {
                        media_id: format!("{name}{index}"),
                        course_id: format!("{name}-course{}", random.below(3)),
                        path: format!("m{}/{}.mp4", random.below(2), random.below(3)),
                        size: content / 2,
                        hash: (random.below(3) > 0).then(|| content.to_string()),
                    }
                })
                .collect()
        };
        let (mut local, mut remote) = (side("l"), side("r"));
        let mut stored: Vec<MediaPair> = (0..random.below(5))
            .map(|_| {
                pair(
                    &format!("l{}", random.below(9)),
                    &format!("r{}", random.below(9)),
                )
            })
            .collect();

        let result = match_media(&local, &remote, &stored);
        matched += result.len();

        let locals: BTreeSet<_> = result.iter().map(|pair| &pair.local_media_id).collect();
        let remotes: BTreeSet<_> = result.iter().map(|pair| &pair.remote_media_id).collect();
        assert_eq!((locals.len(), remotes.len()), (result.len(), result.len()));

        for new in result.iter().filter(|pair| !stored.contains(pair)) {
            let a = local.iter().find(|m| m.media_id == new.local_media_id);
            let b = remote.iter().find(|m| m.media_id == new.remote_media_id);
            let (a, b) = (a.unwrap(), b.unwrap());
            assert!(a.size > 0 && a.size == b.size, "{a:?} {b:?}");
            assert!(
                a.hash.is_none() || b.hash.is_none() || a.hash == b.hash,
                "{a:?} {b:?}"
            );
        }

        assert_eq!(match_media(&local, &remote, &result), result, "stable");

        random.shuffle(&mut local);
        random.shuffle(&mut remote);
        random.shuffle(&mut stored);
        assert_eq!(match_media(&local, &remote, &stored), result, "input order");

        // Neither side is special.
        let swap = |pairs: &[MediaPair]| -> Vec<MediaPair> {
            pairs
                .iter()
                .map(|p| pair(&p.remote_media_id, &p.local_media_id))
                .collect()
        };
        let mut mirrored = swap(&match_media(&remote, &local, &swap(&stored)));
        mirrored.sort();
        assert_eq!(mirrored, result, "mirrored");
    }
    assert!(
        matched > 2_000,
        "the generator must produce pairs: {matched}"
    );
}

/// Comparing every copy with every other would take hundreds of millions of steps here, which
/// shows as a test that does not end in reasonable time rather than as a time limit.
#[test]
fn a_large_library_full_of_copies_matches_completely() {
    let side = |name: &str| -> Vec<SyncMedia> {
        let mut media = Vec::new();
        for course in 0..100 {
            for lesson in 0..100 {
                let folder = format!("{name}{course}/module {lesson}");
                // One lesson of its own, and one vignette repeated ten thousand times.
                media.push(file(
                    &format!("{folder}/lesson.mp4"),
                    &format!("{course}-{lesson}"),
                ));
                media.push(file(&format!("{folder}/vignette.mp4"), "vignette"));
            }
        }
        media
    };
    let (local, remote) = (side("a"), side("s"));
    assert_eq!(local.len(), 20_000);

    let pairs = match_media(&local, &remote, &[]);
    assert_eq!(pairs.len(), 20_000);
    assert!(
        pairs
            .iter()
            .all(|pair| pair.local_media_id[1..] == pair.remote_media_id[1..])
    );
    assert_eq!(match_media(&local, &remote, &pairs), pairs);

    // Without the lessons nothing links the courses, and every vignette is tied.
    let copies = |media: &[SyncMedia]| -> Vec<SyncMedia> {
        media
            .iter()
            .filter(|media| media.hash.as_deref() == Some("vignette"))
            .cloned()
            .collect()
    };
    assert_eq!(match_media(&copies(&local), &copies(&remote), &[]), []);
}
