//! The entrance: which folder, if any, a newly opened tab belongs to.
//!
//! Pure decision: no threads, I/O or clock. Every `now` is the time since the
//! server started, and must never go backwards, so read the clock while holding
//! the lock around [`Entrance`].
//!
//! A tab counts the clicks since `lookback` before it arrived. Unused clicks of
//! one folder send it there at once; of two or more folders, to the list. With
//! none unused, it follows the newest click that another tab used, after
//! `settle`: one clicked folder never ends in the list, however many tabs or
//! abandoned connections there are. A tab that got the list may then listen for
//! the next click.

use std::time::Duration;

/// The id of an open folder.
pub type FolderId = u128;

/// The most tabs that wait to enter at once, and the most that listen.
pub const MAX_WAITING: usize = 8;

/// How long a tab that shows the list listens for a click.
pub const LISTENING: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug)]
pub struct Timing {
    /// How long after a click another tab used it is followed, so that a newer
    /// click can arrive first.
    pub settle: Duration,
    /// How long before a tab a click may have arrived and still count for it.
    pub lookback: Duration,
    /// How long a tab with no click waits before it gets the list.
    pub wait: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            settle: Duration::from_millis(1000),
            lookback: Duration::from_secs(10),
            wait: Duration::from_millis(2000),
        }
    }
}

/// A waiting tab.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TabId(u64);

#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// Send the tab to this folder. The tab is no longer waiting.
    Go(FolderId),
    /// Show the list, with these clicked folders on top, newest first. The tab
    /// is no longer waiting.
    List(Vec<FolderId>),
    /// Ask again at this time, or sooner if anything changes.
    Wait(Duration),
    /// Stop listening: there is nothing for this tab.
    Done,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[cfg_attr(test, derive(Debug))]
enum Use {
    Unused,
    /// A tab went to its folder.
    Used,
    /// It was shown in a list because two folders were clicked.
    Listed,
}

struct Click {
    folder: FolderId,
    at: Duration,
    /// Which click this was, counting from 0.
    number: u64,
    state: Use,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Entering,
    /// An entering tab pushed out by newer ones: decided without more waiting.
    Evicted,
    /// Shows the list, made when this many clicks had been counted.
    Listening(u64),
}

struct Tab {
    id: TabId,
    arrived: Duration,
    kind: Kind,
}

/// The waiting tabs and the recent clicks.
///
/// After [`click`](Self::click), [`arrive`](Self::arrive),
/// [`listen`](Self::listen), [`leave`](Self::leave) or a decision other than
/// [`Decision::Wait`], wake the other waiting tabs so they evaluate again.
#[derive(Default)]
pub struct Entrance {
    timing: Timing,
    /// Oldest first.
    tabs: Vec<Tab>,
    /// Oldest first.
    clicks: Vec<Click>,
    next_tab: u64,
    counted: u64,
}

impl Entrance {
    pub fn new(timing: Timing) -> Self {
        Self {
            timing,
            ..Self::default()
        }
    }

    pub fn click(&mut self, folder: FolderId, now: Duration) {
        self.prune(now);
        self.clicks.push(Click {
            folder,
            at: now,
            number: self.counted,
            state: Use::Unused,
        });
        self.counted += 1;
    }

    /// A new tab. When too many already wait, the oldest is pushed out: it is
    /// the likeliest to be abandoned.
    pub fn arrive(&mut self, now: Duration) -> TabId {
        self.prune(now);
        let mut entering = self.tabs.iter_mut().filter(|t| t.kind == Kind::Entering);
        if let Some(oldest) = entering.next()
            && entering.count() + 1 >= MAX_WAITING
        {
            oldest.kind = Kind::Evicted;
        }
        self.add(now, Kind::Entering)
    }

    /// What to give [`listen`](Self::listen) for a list made now.
    pub fn mark(&self) -> u64 {
        self.counted
    }

    /// A tab that shows a list made at `since`. When too many already listen,
    /// the oldest is dropped.
    pub fn listen(&mut self, since: u64, now: Duration) -> TabId {
        self.prune(now);
        let listening = |t: &Tab| matches!(t.kind, Kind::Listening(_));
        if self.tabs.iter().filter(|&t| listening(t)).count() >= MAX_WAITING
            && let Some(oldest) = self.tabs.iter().position(listening)
        {
            self.tabs.remove(oldest);
        }
        self.add(now, Kind::Listening(since))
    }

    fn add(&mut self, arrived: Duration, kind: Kind) -> TabId {
        let id = TabId(self.next_tab);
        self.next_tab += 1;
        self.tabs.push(Tab { id, arrived, kind });
        id
    }

    /// The tab closed while waiting.
    pub fn leave(&mut self, tab: TabId) {
        self.tabs.retain(|t| t.id != tab);
    }

    /// Decides for one waiting tab. An unknown tab is [`Decision::Done`].
    pub fn evaluate(&mut self, tab: TabId, now: Duration) -> Decision {
        let Some(at) = self.tabs.iter().position(|t| t.id == tab) else {
            return Decision::Done;
        };
        self.prune(now);
        let Tab { arrived, kind, .. } = self.tabs[at];
        let decision = match kind {
            Kind::Entering => {
                // An older tab's clicks include this one's, so it goes first.
                let behind = self.tabs[..at].iter().any(|t| t.kind == Kind::Entering);
                self.entering(arrived, behind, now)
            }
            Kind::Evicted => self.evicted(arrived),
            Kind::Listening(since) => self.listening(arrived, since, now),
        };
        if !matches!(decision, Decision::Wait(_)) {
            self.leave(tab);
        }
        decision
    }

    fn entering(&mut self, arrived: Duration, behind: bool, now: Duration) -> Decision {
        let from = arrived.saturating_sub(self.timing.lookback);
        let relevant = move |c: &Click| c.at >= from;
        let unused = self.folders(|c| relevant(c) && c.state == Use::Unused);
        match unused[..] {
            [_] if behind => return Decision::Wait(now + self.timing.settle),
            [folder] => return self.claim(folder, relevant),
            [_, _, ..] => {
                for click in &mut self.clicks {
                    if relevant(click) && click.state == Use::Unused {
                        click.state = Use::Listed;
                    }
                }
                return Decision::List(unused);
            }
            [] => {}
        }
        match self.clicks.iter().rev().find(|&c| relevant(c)) {
            Some(click) if click.state == Use::Used => self.follow(click, arrived, now),
            Some(_) => Decision::List(self.folders(|c| relevant(c) && c.state != Use::Used)),
            None if now >= arrived + self.timing.wait => Decision::List(Vec::new()),
            None => Decision::Wait(arrived + self.timing.wait),
        }
    }

    /// The answer for a tab that must not wait: a folder only if there is no
    /// other it could belong to. It takes no click from the tabs still waiting.
    fn evicted(&self, arrived: Duration) -> Decision {
        let from = arrived.saturating_sub(self.timing.lookback);
        match self.folders(|c| c.at >= from)[..] {
            [folder] => Decision::Go(folder),
            _ => Decision::List(self.folders(|c| c.at >= from && c.state != Use::Used)),
        }
    }

    fn listening(&mut self, arrived: Duration, since: u64, now: Duration) -> Decision {
        let new = move |c: &Click| c.number >= since;
        match self.folders(|c| new(c) && c.state == Use::Unused)[..] {
            // Entering tabs go first.
            [folder] if !self.tabs.iter().any(|t| t.kind == Kind::Entering) => {
                return self.claim(folder, new);
            }
            [] => {
                if let Some(click) = self.clicks.iter().rev().find(|&c| new(c))
                    && click.state == Use::Used
                {
                    return self.follow(click, arrived, now);
                }
            }
            // Behind an entering tab, or two folders: the user chooses.
            _ => {}
        }
        let end = arrived + LISTENING;
        if now >= end {
            Decision::Done
        } else {
            Decision::Wait(end)
        }
    }

    /// Takes every unused click of `folder` that counts.
    fn claim(&mut self, folder: FolderId, counts: impl Fn(&Click) -> bool) -> Decision {
        for click in &mut self.clicks {
            if click.folder == folder && click.state == Use::Unused && counts(click) {
                click.state = Use::Used;
            }
        }
        Decision::Go(folder)
    }

    /// Goes where another tab went, once no newer click has had time to come.
    fn follow(&self, click: &Click, arrived: Duration, now: Duration) -> Decision {
        let due = arrived.max(click.at) + self.timing.settle;
        if now >= due {
            Decision::Go(click.folder)
        } else {
            Decision::Wait(due)
        }
    }

    /// The folders of the clicks that `counts`, newest first, each once.
    fn folders(&self, counts: impl Fn(&Click) -> bool) -> Vec<FolderId> {
        let mut folders = Vec::new();
        for click in self.clicks.iter().rev().filter(|&c| counts(c)) {
            if !folders.contains(&click.folder) {
                folders.push(click.folder);
            }
        }
        folders
    }

    /// Drops clicks that no waiting or later tab can count.
    fn prune(&mut self, now: Duration) {
        let entering = self
            .tabs
            .iter()
            .filter(|t| !matches!(t.kind, Kind::Listening(_)));
        let earliest = entering.map(|t| t.arrived).fold(now, Duration::min);
        let since = earliest.saturating_sub(self.timing.lookback);
        self.clicks.retain(|c| c.at >= since);
    }
}

#[cfg(test)]
mod tests {
    use super::Decision::{Done, Go, List, Wait};
    use super::*;

    const X: FolderId = 1;
    const Y: FolderId = 2;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    fn entrance() -> Entrance {
        Entrance::new(Timing::default())
    }

    #[test]
    fn one_click_after_the_page_goes_at_once() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000));
        assert_eq!(e.evaluate(a, ms(100_000)), Wait(ms(102_000)));
        e.click(X, ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), Go(X));
        assert_eq!(e.evaluate(a, ms(100_200)), Done);
    }

    #[test]
    fn one_click_before_the_page_goes_at_once() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), Go(X));
    }

    #[test]
    fn a_second_tab_follows_the_used_click_after_settle() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(100_100));
        let b = e.arrive(ms(100_200));
        // The older tab claims, even when the younger asks first.
        assert_eq!(e.evaluate(b, ms(100_200)), Wait(ms(101_200)));
        assert_eq!(e.evaluate(a, ms(100_200)), Go(X));
        assert_eq!(e.evaluate(b, ms(100_200)), Wait(ms(101_200)));
        assert_eq!(e.evaluate(b, ms(101_200)), Go(X));
        // A later one too, from its own arrival.
        let c = e.arrive(ms(105_000));
        assert_eq!(e.evaluate(c, ms(105_000)), Wait(ms(106_000)));
        assert_eq!(e.evaluate(c, ms(106_000)), Go(X));
    }

    #[test]
    fn abandoned_tabs_never_turn_one_folder_into_a_list() {
        let mut e = entrance();
        // Never asked about again, as if their connections hung.
        for _ in 0..3 {
            e.arrive(ms(100_000));
        }
        let live = e.arrive(ms(100_100));
        e.click(X, ms(100_200));
        assert_eq!(e.evaluate(live, ms(100_200)), Wait(ms(101_200)));
        // One of them takes the click; the live tab follows.
        assert_eq!(e.evaluate(TabId(0), ms(100_200)), Go(X));
        assert_eq!(e.evaluate(live, ms(101_200)), Go(X));
    }

    #[test]
    fn a_late_click_taken_by_another_tab_is_followed_past_the_wait() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000));
        let b = e.arrive(ms(100_000));
        e.click(X, ms(101_900));
        assert_eq!(e.evaluate(a, ms(101_900)), Go(X));
        assert_eq!(e.evaluate(b, ms(102_000)), Wait(ms(102_900)));
        assert_eq!(e.evaluate(b, ms(102_900)), Go(X));
    }

    #[test]
    fn a_newer_click_wins_over_following_an_older_one() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(100_000));
        assert_eq!(e.evaluate(a, ms(100_000)), Go(X));
        let b = e.arrive(ms(105_000));
        assert_eq!(e.evaluate(b, ms(105_000)), Wait(ms(106_000)));
        e.click(Y, ms(105_900));
        assert_eq!(e.evaluate(b, ms(105_900)), Go(Y));
    }

    #[test]
    fn two_unused_folders_list_and_so_does_a_later_tab() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        e.click(Y, ms(100_100));
        let a = e.arrive(ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), List(vec![Y, X]));
        let b = e.arrive(ms(100_300));
        assert_eq!(e.evaluate(b, ms(100_300)), List(vec![Y, X]));
        // A new click is unambiguous again.
        e.click(X, ms(101_000));
        let c = e.arrive(ms(101_000));
        assert_eq!(e.evaluate(c, ms(101_000)), Go(X));
    }

    #[test]
    fn two_folders_with_a_tab_each_between_go_to_their_own() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000));
        e.click(X, ms(100_100));
        assert_eq!(e.evaluate(a, ms(100_100)), Go(X));
        let b = e.arrive(ms(100_200));
        e.click(Y, ms(100_300));
        assert_eq!(e.evaluate(b, ms(100_300)), Go(Y));
    }

    #[test]
    fn a_claim_takes_every_click_of_the_folder() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        e.click(X, ms(100_100));
        let a = e.arrive(ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), Go(X));
        assert!(e.clicks.iter().all(|c| c.state == Use::Used));
    }

    #[test]
    fn no_click_lists_after_the_wait() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000));
        assert_eq!(e.evaluate(a, ms(101_999)), Wait(ms(102_000)));
        assert_eq!(e.evaluate(a, ms(102_000)), List(vec![]));
    }

    #[test]
    fn lookback_boundary() {
        for (arrival, expected) in [(110_000, Go(X)), (110_001, Wait(ms(112_001)))] {
            let mut e = entrance();
            e.click(X, ms(100_000));
            let a = e.arrive(ms(arrival));
            assert_eq!(e.evaluate(a, ms(arrival)), expected);
        }
    }

    #[test]
    fn a_tab_that_left_no_longer_goes_first() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000));
        let b = e.arrive(ms(100_100));
        e.click(X, ms(100_200));
        e.leave(a);
        assert_eq!(e.evaluate(b, ms(100_200)), Go(X));
    }

    /// A tab that got an empty list, then listens.
    fn listener(e: &mut Entrance, now: u64) -> TabId {
        let since = e.mark();
        e.listen(since, ms(now))
    }

    #[test]
    fn a_listener_takes_the_next_click_only() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = listener(&mut e, 100_000);
        assert_eq!(e.evaluate(a, ms(100_000)), Wait(ms(160_000)));
        e.click(Y, ms(130_000));
        assert_eq!(e.evaluate(a, ms(130_000)), Go(Y));
    }

    #[test]
    fn a_listener_gives_way_to_an_entering_tab_and_follows_it() {
        let mut e = entrance();
        let a = listener(&mut e, 100_000);
        let b = e.arrive(ms(101_000));
        e.click(X, ms(101_100));
        assert_eq!(e.evaluate(a, ms(101_100)), Wait(ms(160_000)));
        assert_eq!(e.evaluate(b, ms(101_100)), Go(X));
        assert_eq!(e.evaluate(a, ms(101_100)), Wait(ms(102_100)));
        assert_eq!(e.evaluate(a, ms(102_100)), Go(X));
    }

    #[test]
    fn a_listener_keeps_waiting_on_two_folders_and_gives_up() {
        let mut e = entrance();
        let a = listener(&mut e, 100_000);
        e.click(X, ms(101_000));
        e.click(Y, ms(101_000));
        assert_eq!(e.evaluate(a, ms(101_000)), Wait(ms(160_000)));
        // Still after another tab has listed them.
        let b = e.arrive(ms(101_100));
        assert_eq!(e.evaluate(b, ms(101_100)), List(vec![Y, X]));
        assert_eq!(e.evaluate(a, ms(101_100)), Wait(ms(160_000)));
        assert_eq!(e.evaluate(a, ms(160_000)), Done);
    }

    #[test]
    fn a_ninth_entering_tab_pushes_out_the_oldest() {
        let mut e = entrance();
        let tabs: Vec<_> = (0..9).map(|_| e.arrive(ms(100_000))).collect();
        assert_eq!(e.evaluate(tabs[0], ms(100_000)), List(vec![]));
        assert_eq!(e.evaluate(tabs[1], ms(100_000)), Wait(ms(102_000)));
        // With a click, the pushed out tab goes there and leaves it unused.
        e.arrive(ms(100_000));
        e.click(X, ms(100_100));
        assert_eq!(e.evaluate(tabs[1], ms(100_100)), Go(X));
        assert_eq!(e.evaluate(tabs[2], ms(100_100)), Go(X));
        assert_eq!(e.clicks[0].state, Use::Used);
    }

    #[test]
    fn listeners_have_their_own_room_and_the_oldest_is_dropped() {
        let mut e = entrance();
        let listeners: Vec<_> = (0..9).map(|_| listener(&mut e, 100_000)).collect();
        assert_eq!(e.evaluate(listeners[0], ms(100_000)), Done);
        assert_eq!(e.evaluate(listeners[1], ms(100_000)), Wait(ms(160_000)));
        let tab = e.arrive(ms(100_000));
        assert_eq!(e.evaluate(tab, ms(100_000)), Wait(ms(102_000)));
    }

    #[test]
    fn pruning_keeps_what_a_waiting_tab_can_count() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(105_000));
        e.click(Y, ms(114_000));
        assert_eq!(e.clicks.len(), 2);
        assert_eq!(e.evaluate(a, ms(114_000)), List(vec![Y, X]));
        e.click(Y, ms(124_001));
        assert_eq!(e.clicks.len(), 1);
    }
}
