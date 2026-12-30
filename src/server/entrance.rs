//! The entrance: which folder, if any, a newly opened tab belongs to.
//!
//! Pure decision: no threads, I/O or clock. Every `now` is the time since the
//! server started, and must never go backwards, so read the clock while holding
//! the lock around [`Entrance`].

use std::time::Duration;

/// The id of an open folder.
pub type FolderId = u128;

/// The most tabs that wait at once.
pub const MAX_WAITING: usize = 8;

#[derive(Clone, Copy, Debug)]
pub struct Timing {
    /// How long nothing new must arrive before a click is taken late.
    pub settle: Duration,
    /// How long before a tab a click may have arrived and still count for it.
    pub lookback: Duration,
    /// How long a tab waits before it gets the list.
    pub wait: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            settle: Duration::from_millis(1500),
            lookback: Duration::from_secs(10),
            wait: Duration::from_secs(15),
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
}

struct Click {
    folder: FolderId,
    at: Duration,
    /// A tab that may have owned it got the list, so no other tab may take it.
    contested: bool,
}

/// The waiting tabs and the unclaimed clicks.
///
/// After [`click`](Self::click), [`arrive`](Self::arrive),
/// [`leave`](Self::leave) or a decision other than [`Decision::Wait`], wake the
/// other waiting tabs so they evaluate again.
#[derive(Default)]
pub struct Entrance {
    timing: Timing,
    tabs: Vec<(TabId, Duration)>,
    clicks: Vec<Click>,
    next_tab: u64,
    last_arrival: Duration,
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
        self.last_arrival = now;
        self.clicks.push(Click {
            folder,
            at: now,
            contested: false,
        });
    }

    /// A new tab. When too many already wait, it is not added, and the error
    /// holds the folders to put on top of its list.
    pub fn arrive(&mut self, now: Duration) -> Result<TabId, Vec<FolderId>> {
        self.prune(now);
        self.last_arrival = now;
        if self.tabs.len() >= MAX_WAITING {
            let since = now.saturating_sub(self.timing.lookback);
            self.retire(since);
            return Err(self.clicked_since(since));
        }
        let id = TabId(self.next_tab);
        self.next_tab += 1;
        self.tabs.push((id, now));
        Ok(id)
    }

    /// The tab closed while waiting.
    pub fn leave(&mut self, tab: TabId) {
        self.tabs.retain(|&(id, _)| id != tab);
    }

    /// Decides for one waiting tab. An unknown tab gets an empty list.
    pub fn evaluate(&mut self, tab: TabId, now: Duration) -> Decision {
        let Some(&(_, arrived)) = self.tabs.iter().find(|&&(id, _)| id == tab) else {
            return Decision::List(Vec::new());
        };
        self.prune(now);
        let since = arrived.saturating_sub(self.timing.lookback);
        let folders = self.clicked_since(since);
        let claimable: Vec<usize> = (0..self.clicks.len())
            .filter(|&i| self.clicks[i].at >= since && !self.clicks[i].contested)
            .collect();
        let outnumbered = self.tabs.len() > claimable.len();
        let deadline = arrived + self.timing.wait;
        let quiet = self.last_arrival + self.timing.settle;

        if folders.len() > 1 || now >= deadline {
            self.retire(since);
            self.leave(tab);
            return Decision::List(folders);
        }
        if let Some(&oldest) = claimable.first() {
            let at_once =
                self.tabs.len() == 1 && claimable.len() == 1 && self.clicks[oldest].at > arrived;
            if at_once || (now >= quiet && !outnumbered) {
                self.leave(tab);
                return Decision::Go(self.clicks.remove(oldest).folder);
            }
            if now < quiet {
                return Decision::Wait(quiet.min(deadline));
            }
        }
        Decision::Wait(deadline)
    }

    /// A tab got the list, so no other tab may take a click it could have
    /// owned: without this, one left alone by the listed ones would take theirs.
    fn retire(&mut self, since: Duration) {
        for click in &mut self.clicks {
            click.contested |= click.at >= since;
        }
    }

    /// The folders clicked at or after `since`, newest first, each once.
    fn clicked_since(&self, since: Duration) -> Vec<FolderId> {
        let mut folders = Vec::new();
        for click in self.clicks.iter().rev().filter(|c| c.at >= since) {
            if !folders.contains(&click.folder) {
                folders.push(click.folder);
            }
        }
        folders
    }

    /// Drops clicks that no waiting or later tab can count.
    fn prune(&mut self, now: Duration) {
        let earliest = self.tabs.iter().map(|&(_, at)| at).fold(now, Duration::min);
        let since = earliest.saturating_sub(self.timing.lookback);
        self.clicks.retain(|c| c.at >= since);
    }
}

#[cfg(test)]
mod tests {
    use super::Decision::{Go, List, Wait};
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
    fn e1_page_before_click_goes_at_once() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        assert_eq!(e.evaluate(a, ms(100_000)), Wait(ms(115_000)));
        e.click(X, ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), Go(X));
    }

    #[test]
    fn e2_click_before_page_goes_after_settle() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(100_200)).unwrap();
        assert_eq!(e.evaluate(a, ms(100_200)), Wait(ms(101_700)));
        assert_eq!(e.evaluate(a, ms(101_699)), Wait(ms(101_700)));
        assert_eq!(e.evaluate(a, ms(101_700)), Go(X));
    }

    #[test]
    fn e3_no_click_lists_at_the_deadline() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        assert_eq!(e.evaluate(a, ms(114_999)), Wait(ms(115_000)));
        assert_eq!(e.evaluate(a, ms(115_000)), List(vec![]));
    }

    #[test]
    fn e4_a_claimed_click_is_gone() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        e.click(X, ms(100_100));
        assert_eq!(e.evaluate(a, ms(100_100)), Go(X));
        let b = e.arrive(ms(101_000)).unwrap();
        assert_eq!(e.evaluate(b, ms(103_000)), Wait(ms(116_000)));
        e.click(Y, ms(103_100));
        assert_eq!(e.evaluate(b, ms(103_100)), Go(Y));
    }

    #[test]
    fn e5_two_folders_close_together_list_in_both_tabs() {
        // Clicks then tabs.
        let mut e = entrance();
        e.click(X, ms(100_000));
        e.click(Y, ms(100_100));
        let a = e.arrive(ms(100_200)).unwrap();
        let b = e.arrive(ms(100_300)).unwrap();
        assert_eq!(e.evaluate(a, ms(100_300)), List(vec![Y, X]));
        assert_eq!(e.evaluate(b, ms(100_300)), List(vec![Y, X]));

        // Tabs then clicks.
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        let b = e.arrive(ms(100_100)).unwrap();
        e.click(X, ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), Wait(ms(101_700)));
        e.click(Y, ms(100_300));
        assert_eq!(e.evaluate(a, ms(100_300)), List(vec![Y, X]));
        assert_eq!(e.evaluate(b, ms(100_300)), List(vec![Y, X]));
    }

    #[test]
    fn e5_a_later_tab_does_not_take_a_click_left_by_a_list() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        e.click(Y, ms(100_500));
        let a = e.arrive(ms(109_000)).unwrap();
        // X is too old for this tab, so only Y is left for it.
        let b = e.arrive(ms(110_200)).unwrap();
        assert_eq!(e.evaluate(a, ms(110_200)), List(vec![Y, X]));
        assert_eq!(e.evaluate(b, ms(112_000)), Wait(ms(125_200)));
        assert_eq!(e.evaluate(b, ms(125_200)), List(vec![Y]));
    }

    #[test]
    fn e6_two_tabs_one_click_both_list() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(100_100)).unwrap();
        let b = e.arrive(ms(100_200)).unwrap();
        assert_eq!(e.evaluate(a, ms(105_000)), Wait(ms(115_100)));
        assert_eq!(e.evaluate(a, ms(115_100)), List(vec![X]));
        // Now alone, but the click may have been the other tab's.
        assert_eq!(e.evaluate(b, ms(115_100)), Wait(ms(115_200)));
        assert_eq!(e.evaluate(b, ms(115_200)), List(vec![X]));
    }

    #[test]
    fn a_tab_that_left_no_longer_competes() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        let b = e.arrive(ms(100_100)).unwrap();
        e.click(X, ms(100_200));
        e.leave(a);
        assert_eq!(e.evaluate(b, ms(101_700)), Go(X));
        assert_eq!(e.evaluate(a, ms(101_700)), List(vec![]));
    }

    #[test]
    fn as_many_clicks_as_tabs_are_shared_out() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        let b = e.arrive(ms(100_100)).unwrap();
        e.click(X, ms(100_200));
        e.click(X, ms(100_300));
        assert_eq!(e.evaluate(a, ms(101_800)), Go(X));
        assert_eq!(e.evaluate(b, ms(101_800)), Go(X));
    }

    #[test]
    fn e9_the_second_button_can_win() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        e.click(Y, ms(100_100));
        assert_eq!(e.evaluate(a, ms(100_100)), Go(Y));
    }

    #[test]
    fn lookback_boundary() {
        for (arrival, expected) in [(110_000, Go(X)), (110_001, Wait(ms(125_001)))] {
            let mut e = entrance();
            e.click(X, ms(100_000));
            let a = e.arrive(ms(arrival)).unwrap();
            assert_eq!(e.evaluate(a, ms(arrival + 1500)), expected);
        }
    }

    #[test]
    fn two_clicks_each_after_their_own_tab_both_go_at_once() {
        let mut e = entrance();
        let a = e.arrive(ms(100_000)).unwrap();
        e.click(X, ms(100_100));
        assert_eq!(e.evaluate(a, ms(100_100)), Go(X));
        let b = e.arrive(ms(100_200)).unwrap();
        e.click(Y, ms(100_300));
        assert_eq!(e.evaluate(b, ms(100_300)), Go(Y));
    }

    #[test]
    fn two_clicks_each_before_their_own_tab_both_list() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(100_100)).unwrap();
        assert_eq!(e.evaluate(a, ms(100_100)), Wait(ms(101_600)));
        e.click(Y, ms(100_200));
        assert_eq!(e.evaluate(a, ms(100_200)), List(vec![Y, X]));
        let b = e.arrive(ms(100_300)).unwrap();
        assert_eq!(e.evaluate(b, ms(100_300)), List(vec![Y, X]));
    }

    #[test]
    fn a_ninth_tabs_list_leaves_the_click_to_nobody() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let tabs: Vec<_> = (0..8).map(|_| e.arrive(ms(100_100)).unwrap()).collect();
        assert_eq!(e.arrive(ms(100_200)), Err(vec![X]));
        for &tab in &tabs[1..] {
            e.leave(tab);
        }
        assert_eq!(e.evaluate(tabs[0], ms(102_000)), Wait(ms(115_100)));
        assert_eq!(e.evaluate(tabs[0], ms(115_100)), List(vec![X]));
    }

    #[test]
    fn pruning_keeps_what_a_waiting_tab_can_count() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let a = e.arrive(ms(105_000)).unwrap();
        e.click(Y, ms(114_000));
        assert_eq!(e.clicks.len(), 2);
        assert_eq!(e.evaluate(a, ms(114_000)), List(vec![Y, X]));
        e.click(Y, ms(124_001));
        assert_eq!(e.clicks.len(), 1);
    }

    #[test]
    fn a_ninth_tab_is_not_held() {
        let mut e = entrance();
        e.click(X, ms(100_000));
        let tabs: Vec<_> = (0..8).map(|_| e.arrive(ms(100_100)).unwrap()).collect();
        assert_eq!(e.arrive(ms(100_200)), Err(vec![X]));
        e.leave(tabs[0]);
        assert!(e.arrive(ms(100_300)).is_ok());
    }
}
