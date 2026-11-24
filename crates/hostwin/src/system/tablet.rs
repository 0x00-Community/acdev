use std::cell::Cell;
use std::ptr::NonNull;
use std::rc::Rc;

use acde::model::Pen;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventSubtype, NSEventType, NSPointingDeviceType};
use objc2_core_graphics::{CGEvent, CGEventField};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub(crate) struct State {
    pub pen: Option<Pen>,
    pub eraser: bool,
}

pub(crate) struct Tablet {
    state: Rc<Cell<State>>,
    monitor: Option<Retained<AnyObject>>,
}

impl Tablet {
    pub(crate) fn watch() -> Self {
        let state = Rc::new(Cell::new(State::default()));
        let seen = state.clone();
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            seen.set(read(seen.get(), unsafe { event.as_ref() }));
            event.as_ptr()
        });
        let mask = NSEventMask::MouseMoved
            | NSEventMask::LeftMouseDown
            | NSEventMask::LeftMouseUp
            | NSEventMask::LeftMouseDragged
            | NSEventMask::RightMouseDown
            | NSEventMask::RightMouseUp
            | NSEventMask::RightMouseDragged
            | NSEventMask::OtherMouseDown
            | NSEventMask::OtherMouseUp
            | NSEventMask::OtherMouseDragged
            | NSEventMask::TabletProximity;
        let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) };
        if monitor.is_none() {
            log::warn!("host window: no event monitor, a pen reads as a mouse");
        }
        Self { state, monitor }
    }

    pub(crate) fn pen(&self) -> Option<Pen> {
        self.state.get().pen
    }
}

impl Drop for Tablet {
    fn drop(&mut self) {
        if let Some(monitor) = self.monitor.take() {
            unsafe { NSEvent::removeMonitor(&monitor) };
        }
    }
}

pub(crate) fn read(state: State, event: &NSEvent) -> State {
    let kind = event.r#type();
    if kind == NSEventType::TabletProximity {
        return State { eraser: eraser(event), ..state };
    }
    if kind == NSEventType::TabletPoint {
        return state;
    }
    match event.subtype() {
        NSEventSubtype::TabletPoint => State { pen: Some(point(event, state.eraser)), ..state },
        NSEventSubtype::TabletProximity => {
            let eraser = eraser(event);
            State { pen: event.isEnteringProximity().then_some(Pen { eraser, ..Pen::default() }), eraser }
        }
        _ => State { pen: None, ..state },
    }
}

fn eraser(event: &NSEvent) -> bool {
    event.isEnteringProximity() && event.pointingDeviceType() == NSPointingDeviceType::Eraser
}

fn point(event: &NSEvent, eraser: bool) -> Pen {
    let tilt = event.tilt();
    let degrees = |part: f64| (part * 90.0).round().clamp(-90.0, 90.0);
    let fine = event.CGEvent().map_or(0.0, |cg| CGEvent::double_value_field(Some(&*cg), CGEventField::TabletEventPointPressure));
    let pressure = if fine > 0.0 { fine } else { f64::from(event.pressure()) };
    Pen {
        pressure: pressure.clamp(0.0, 1.0),
        tangential_pressure: f64::from(event.tangentialPressure()).clamp(-1.0, 1.0),
        tilt_x: degrees(tilt.x),
        tilt_y: degrees(tilt.y),
        twist: f64::from(event.rotation()).trunc().rem_euclid(360.0),
        eraser,
    }
}

#[cfg(test)]
mod tests {
    use objc2_core_foundation::{CFRetained, CGPoint};
    use objc2_core_graphics::{CGEventMouseSubtype, CGEventType, CGMouseButton};

    use super::*;

    fn mouse(kind: CGEventType, subtype: CGEventMouseSubtype) -> CFRetained<CGEvent> {
        let event = CGEvent::new_mouse_event(None, kind, CGPoint::new(40.0, 30.0), CGMouseButton::Left).expect("mouse event");
        CGEvent::set_integer_value_field(Some(&event), CGEventField::MouseEventSubtype, i64::from(subtype.0));
        event
    }

    fn tablet(kind: CGEventType, pressure: f64, tilt: (f64, f64), rotation: f64) -> CFRetained<CGEvent> {
        let event = mouse(kind, CGEventMouseSubtype::TabletPoint);
        CGEvent::set_double_value_field(Some(&event), CGEventField::MouseEventPressure, pressure);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventPointPressure, pressure);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventTiltX, tilt.0);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventTiltY, tilt.1);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventRotation, rotation);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventTangentialPressure, 0.25);
        event
    }

    fn proximity(entering: bool, pointer: NSPointingDeviceType) -> CFRetained<CGEvent> {
        let event = CGEvent::new(None).expect("event");
        CGEvent::set_type(Some(&event), CGEventType::TabletProximity);
        CGEvent::set_integer_value_field(Some(&event), CGEventField::TabletProximityEventPointerType, pointer.0 as i64);
        CGEvent::set_integer_value_field(Some(&event), CGEventField::TabletProximityEventEnterProximity, i64::from(entering));
        event
    }

    fn ns(event: &CGEvent) -> Retained<NSEvent> {
        NSEvent::eventWithCGEvent(event).expect("NSEvent from CGEvent")
    }

    fn pressure(state: &State) -> Option<f64> {
        state.pen.map(|pen| (pen.pressure * 10_000.0).round() / 10_000.0)
    }

    #[test]
    fn a_tablet_point_becomes_a_pen_with_pressure_tilt_and_twist_and_a_mouse_clears_it() {
        let drag = ns(&tablet(CGEventType::LeftMouseDragged, 0.625, (0.5, -0.3), 370.0));
        assert_eq!((drag.r#type(), drag.subtype()), (NSEventType::LeftMouseDragged, NSEventSubtype::TabletPoint));
        let state = read(State::default(), &drag);
        let pen = state.pen.expect("a pen");
        assert_eq!((pressure(&state), (f64::from(drag.pressure()) * 10_000.0).round() / 10_000.0), (Some(0.625), 0.6235));
        assert_eq!((pen.tilt_x, pen.tilt_y, pen.twist, pen.eraser), (45.0, -27.0, 10.0, false));
        assert_eq!((pen.tangential_pressure * 1000.0).round(), 250.0);
        let hover = read(state, &ns(&tablet(CGEventType::MouseMoved, 0.0, (0.0, 0.0), 300.0)));
        assert_eq!((pressure(&hover), hover.pen.map(|pen| pen.twist)), (Some(0.0), Some(300.0)));
        let plain = read(hover, &ns(&mouse(CGEventType::MouseMoved, CGEventMouseSubtype::Default)));
        assert_eq!(plain, State::default());
        let coarse = mouse(CGEventType::LeftMouseDragged, CGEventMouseSubtype::TabletPoint);
        CGEvent::set_double_value_field(Some(&coarse), CGEventField::MouseEventPressure, 0.4);
        assert_eq!(pressure(&read(State::default(), &ns(&coarse))), Some(0.4));
    }

    #[test]
    fn the_eraser_end_is_known_from_proximity_until_the_pen_leaves() {
        let near = ns(&proximity(true, NSPointingDeviceType::Eraser));
        assert_eq!((near.r#type(), near.isEnteringProximity(), near.pointingDeviceType()), (NSEventType::TabletProximity, true, NSPointingDeviceType::Eraser));
        let state = read(State::default(), &near);
        assert_eq!(state, State { pen: None, eraser: true });
        let down = read(state, &ns(&tablet(CGEventType::LeftMouseDown, 0.5, (0.0, 0.0), 0.0)));
        assert_eq!(down.pen.map(|pen| pen.eraser), Some(true));
        let away = read(down, &ns(&proximity(false, NSPointingDeviceType::Eraser)));
        assert!(!away.eraser);
        let tip = read(away, &ns(&proximity(true, NSPointingDeviceType::Pen)));
        let down = read(tip, &ns(&tablet(CGEventType::LeftMouseDown, 0.5, (0.0, 0.0), 0.0)));
        assert_eq!(down.pen.map(|pen| pen.eraser), Some(false));
    }
}
