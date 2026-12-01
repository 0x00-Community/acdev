use std::collections::HashMap;
use std::sync::Arc;

use acde::runtime::Outgoing;

pub(crate) struct DataDrag {
    pub source: u32,
    pub data: HashMap<String, String>,
    pub files: Vec<Arc<Outgoing>>,
    pub over: Option<u32>,
}

#[derive(Debug, PartialEq)]
pub(crate) struct HandedOff {
    pub source: u32,
    pub left: Option<u32>,
    pub files: usize,
}

#[derive(Default)]
pub(crate) struct Outbound {
    source: Option<u32>,
}

impl Outbound {
    pub fn leaves((x, y): (f64, f64), [w, h]: [f64; 2]) -> bool {
        x < 0.0 || y < 0.0 || x >= w || y >= h
    }

    pub fn hand_off(
        &mut self,
        drag: &mut Option<DataDrag>,
        pointer: (f64, f64),
        size: [f64; 2],
        begin: impl FnOnce(&[Arc<Outgoing>]) -> bool,
    ) -> Option<HandedOff> {
        let current = drag.as_ref()?;
        if self.source.is_some() || current.files.is_empty() || !Self::leaves(pointer, size) || !begin(&current.files) {
            return None;
        }
        let DataDrag { source, over, files, .. } = drag.take()?;
        self.source = Some(source);
        Some(HandedOff { source, left: over, files: files.len() })
    }

    pub fn ended(&mut self) -> Option<u32> {
        self.source.take()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: [f64; 2] = [800.0, 600.0];

    fn drag(files: usize) -> Option<DataDrag> {
        let files = (0..files).map(|i| Arc::new(Outgoing::bytes(&format!("{i}.txt"), vec![b'x']))).collect();
        Some(DataDrag { source: 7, data: HashMap::from([("text/plain".into(), "x".into())]), files, over: Some(9) })
    }

    #[test]
    fn a_drag_with_files_goes_to_the_system_once_it_leaves_the_host_window() {
        let mut outbound = Outbound::default();
        let mut data = drag(2);
        let mut asked = Vec::new();
        assert_eq!(outbound.hand_off(&mut data, (799.0, 599.0), SIZE, |_| panic!("still inside")), None);
        let handed = outbound.hand_off(&mut data, (810.0, 300.0), SIZE, |files| {
            asked.push(files.len());
            true
        });
        assert_eq!(handed, Some(HandedOff { source: 7, left: Some(9), files: 2 }));
        assert_eq!(asked, [2]);
        assert!(data.is_none(), "the host window no longer runs the drag");
        assert_eq!(outbound.ended(), Some(7));
        assert_eq!(outbound.ended(), None, "the source hears the end once");
    }

    #[test]
    fn a_drag_without_files_or_one_the_system_refuses_stays_in_the_host_window() {
        let mut outbound = Outbound::default();
        let mut data = drag(0);
        assert_eq!(outbound.hand_off(&mut data, (-1.0, 10.0), SIZE, |_| panic!("no files to give")), None);
        assert!(data.is_some());
        let mut data = drag(1);
        assert_eq!(outbound.hand_off(&mut data, (10.0, -1.0), SIZE, |_| false), None);
        assert!(data.is_some());
        assert_eq!(outbound.ended(), None);
    }

    #[test]
    fn a_second_drag_is_not_handed_off_while_the_first_is_with_the_system() {
        let mut outbound = Outbound::default();
        let (mut first, mut second) = (drag(1), drag(1));
        assert!(outbound.hand_off(&mut first, (900.0, 0.0), SIZE, |_| true).is_some());
        assert_eq!(outbound.hand_off(&mut second, (900.0, 0.0), SIZE, |_| panic!("one at a time")), None);
        assert_eq!(outbound.ended(), Some(7));
        assert!(outbound.hand_off(&mut second, (900.0, 0.0), SIZE, |_| true).is_some());
    }

    #[test]
    fn the_edges_of_the_content_count_as_inside() {
        assert!(!Outbound::leaves((0.0, 0.0), SIZE));
        assert!(Outbound::leaves((800.0, 10.0), SIZE));
        assert!(Outbound::leaves((10.0, 600.0), SIZE));
        assert!(Outbound::leaves((-0.5, 10.0), SIZE));
    }
}
