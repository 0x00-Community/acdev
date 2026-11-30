use std::collections::HashMap;
use std::path::PathBuf;

use acde::model::Event;

use crate::platform::FileDrag;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Target {
    pub window: u32,
    pub at: [f64; 2],
}

#[derive(Default)]
pub(crate) struct FileDragging {
    paths: Vec<PathBuf>,
    over: Option<u32>,
    active: bool,
}

impl FileDragging {
    pub fn step(&mut self, drag: FileDrag, pointer: [f64; 2], hit: impl Fn([f64; 2]) -> Option<Target>) -> Vec<(u32, Event)> {
        let mut out = Vec::new();
        match drag {
            FileDrag::Enter { paths, at } => {
                self.leave(&mut out);
                self.paths = paths;
                self.active = true;
                self.over(hit(at.unwrap_or(pointer)), &mut out);
            }
            FileDrag::Move { at } if self.active => self.over(hit(at), &mut out),
            FileDrag::Move { .. } => {}
            FileDrag::Leave => {
                self.leave(&mut out);
                self.paths.clear();
            }
            FileDrag::Drop { paths, at } => {
                let paths = if paths.is_empty() { std::mem::take(&mut self.paths) } else { paths };
                let target = hit(at.unwrap_or(pointer));
                if !paths.is_empty()
                    && let Some(target) = target
                {
                    if self.over != Some(target.window) {
                        self.leave(&mut out);
                        out.push((target.window, enter(target.at)));
                    }
                    let files = paths.iter().map(|path| path.display().to_string()).collect();
                    let [x, y] = target.at;
                    out.push((
                        target.window,
                        Event { kind: "dnddrop".into(), x: Some(x), y: Some(y), data: Some(HashMap::new()), files: Some(files), ..Default::default() },
                    ));
                    self.over = None;
                } else {
                    self.leave(&mut out);
                }
                self.active = false;
                self.paths.clear();
            }
        }
        out
    }

    fn over(&mut self, target: Option<Target>, out: &mut Vec<(u32, Event)>) {
        let Some(target) = target else { return self.leave(out) };
        let [x, y] = target.at;
        if self.over == Some(target.window) {
            return out.push((target.window, Event { kind: "dndmove".into(), x: Some(x), y: Some(y), ..Default::default() }));
        }
        self.leave(out);
        self.over = Some(target.window);
        out.push((target.window, enter(target.at)));
    }

    fn leave(&mut self, out: &mut Vec<(u32, Event)>) {
        if let Some(window) = self.over.take() {
            out.push((window, Event::named("dndleave")));
        }
    }
}

fn enter([x, y]: [f64; 2]) -> Event {
    Event { kind: "dndenter".into(), x: Some(x), y: Some(y), mime: Some(vec!["Files".into()]), ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn two_windows([x, y]: [f64; 2]) -> Option<Target> {
        match x {
            ..0.0 => None,
            ..100.0 => Some(Target { window: 1, at: [x, y - 30.0] }),
            _ => Some(Target { window: 2, at: [x - 100.0, y - 30.0] }),
        }
    }

    type Seen = (u32, String, Option<[f64; 2]>, Option<Vec<String>>);

    fn seen(events: &[(u32, Event)]) -> Vec<Seen> {
        events.iter().map(|(window, e)| (*window, e.kind.to_string(), e.x.zip(e.y).map(|(x, y)| [x, y]), e.files.clone())).collect()
    }

    fn files(paths: &[&str]) -> Vec<PathBuf> {
        paths.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn a_drag_enters_moves_over_windows_and_drops_every_file_in_one_drop() {
        let mut drag = FileDragging::default();
        let mut step = |d| seen(&drag.step(d, [0.0, 0.0], two_windows));
        assert_eq!(step(FileDrag::Enter { paths: files(&["/a.txt", "/b.md"]), at: Some([10.0, 40.0]) }), [(1, "dndenter".into(), Some([10.0, 10.0]), None)]);
        assert_eq!(step(FileDrag::Move { at: [20.0, 50.0] }), [(1, "dndmove".into(), Some([20.0, 20.0]), None)]);
        assert_eq!(step(FileDrag::Move { at: [150.0, 50.0] }), [(1, "dndleave".into(), None, None), (2, "dndenter".into(), Some([50.0, 20.0]), None)]);
        assert_eq!(
            step(FileDrag::Drop { paths: files(&["/a.txt", "/b.md"]), at: Some([150.0, 60.0]) }),
            [(2, "dnddrop".into(), Some([50.0, 30.0]), Some(vec!["/a.txt".into(), "/b.md".into()]))]
        );
        assert_eq!(step(FileDrag::Move { at: [20.0, 50.0] }), []);
    }

    #[test]
    fn leaving_the_host_window_or_dropping_where_no_page_is_leaves_the_page() {
        let mut drag = FileDragging::default();
        let mut step = |d| seen(&drag.step(d, [0.0, 0.0], two_windows));
        step(FileDrag::Enter { paths: files(&["/a.txt"]), at: Some([10.0, 40.0]) });
        assert_eq!(step(FileDrag::Leave), [(1, "dndleave".into(), None, None)]);
        assert_eq!(step(FileDrag::Leave), []);
        step(FileDrag::Enter { paths: files(&["/a.txt"]), at: Some([10.0, 40.0]) });
        assert_eq!(step(FileDrag::Drop { paths: files(&["/a.txt"]), at: Some([-5.0, 40.0]) }), [(1, "dndleave".into(), None, None)]);
    }

    #[test]
    fn without_positions_the_pointer_is_used_and_a_drop_alone_enters_first() {
        let mut drag = FileDragging::default();
        let events = seen(&drag.step(FileDrag::Drop { paths: files(&["/a.txt"]), at: None }, [150.0, 30.0], two_windows));
        assert_eq!(events, [(2, "dndenter".into(), Some([50.0, 0.0]), None), (2, "dnddrop".into(), Some([50.0, 0.0]), Some(vec!["/a.txt".into()]))]);
        let mut hovered = FileDragging::default();
        hovered.step(FileDrag::Enter { paths: files(&["/x", "/y"]), at: None }, [10.0, 30.0], two_windows);
        let events = seen(&hovered.step(FileDrag::Drop { paths: Vec::new(), at: None }, [10.0, 30.0], two_windows));
        assert_eq!(events, [(1, "dnddrop".into(), Some([10.0, 0.0]), Some(vec!["/x".into(), "/y".into()]))]);
    }
}
