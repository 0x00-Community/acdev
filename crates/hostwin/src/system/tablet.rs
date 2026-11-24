use std::cell::Cell;
use std::ptr::NonNull;
use std::rc::Rc;

use acde::model::Pen;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventSubtype, NSEventType, NSPointingDeviceType};
use objc2_core_graphics::{CGEvent, CGEventField, CGEventMouseSubtype, CGEventType};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub(crate) struct State {
    pub pen: Option<Pen>,
    pub eraser: bool,
    pub pressed: u32,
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
            let ns = unsafe { event.as_ref() };
            let before = seen.get();
            let after = read(before, ns);
            seen.set(after);
            if ns.r#type() == NSEventType::TabletPoint
                && after.pen != before.pen
                && let Some(moved) = motion(ns, after.pressed)
            {
                return Retained::autorelease_ptr(moved);
            }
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
            | NSEventMask::TabletPoint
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
        return State { pen: state.pen.map(|_| point(event, state.eraser)), ..state };
    }
    let bit = || 1u32.checked_shl(u32::try_from(event.buttonNumber()).unwrap_or(u32::MAX)).unwrap_or(0);
    let pressed = match kind {
        NSEventType::LeftMouseDown | NSEventType::RightMouseDown | NSEventType::OtherMouseDown => state.pressed | bit(),
        NSEventType::LeftMouseUp | NSEventType::RightMouseUp | NSEventType::OtherMouseUp => state.pressed & !bit(),
        _ => state.pressed,
    };
    match event.subtype() {
        NSEventSubtype::TabletPoint => State { pen: Some(point(event, state.eraser)), pressed, ..state },
        NSEventSubtype::TabletProximity => {
            let eraser = eraser(event);
            State { pen: event.isEnteringProximity().then_some(Pen { eraser, ..Pen::default() }), eraser, pressed }
        }
        _ => State { pen: None, pressed, ..state },
    }
}

pub(crate) fn motion(point: &NSEvent, pressed: u32) -> Option<Retained<NSEvent>> {
    let (kind, button) = match pressed {
        0 => (CGEventType::MouseMoved, 0),
        _ if pressed & 1 != 0 => (CGEventType::LeftMouseDragged, 0),
        _ if pressed & 2 != 0 => (CGEventType::RightMouseDragged, 1),
        _ => (CGEventType::OtherMouseDragged, pressed.trailing_zeros()),
    };
    let source = point.CGEvent()?;
    let event = CGEvent::new_copy(Some(&source))?;
    let set = |field: CGEventField, value: i64| CGEvent::set_integer_value_field(Some(&event), field, value);
    CGEvent::set_type(Some(&event), kind);
    set(CGEventField::MouseEventSubtype, i64::from(CGEventMouseSubtype::TabletPoint.0));
    set(CGEventField::MouseEventButtonNumber, i64::from(button));
    let window = i64::try_from(point.windowNumber()).unwrap_or(0);
    if window != 0 {
        set(CGEventField::MouseEventWindowUnderMousePointer, window);
        set(CGEventField::MouseEventWindowUnderMousePointerThatCanHandleThisEvent, window);
    }
    for field in [
        CGEventField::TabletEventPointX,
        CGEventField::TabletEventPointY,
        CGEventField::TabletEventPointZ,
        CGEventField::TabletEventPointButtons,
        CGEventField::TabletEventDeviceID,
    ] {
        set(field, CGEvent::integer_value_field(Some(&source), field));
    }
    let copy = |from: CGEventField, to: CGEventField| CGEvent::set_double_value_field(Some(&event), to, CGEvent::double_value_field(Some(&source), from));
    copy(CGEventField::TabletEventPointPressure, CGEventField::MouseEventPressure);
    for field in [
        CGEventField::TabletEventPointPressure,
        CGEventField::TabletEventTiltX,
        CGEventField::TabletEventTiltY,
        CGEventField::TabletEventRotation,
        CGEventField::TabletEventTangentialPressure,
    ] {
        copy(field, field);
    }
    NSEvent::eventWithCGEvent(&event)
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
    use objc2_core_graphics::CGMouseButton;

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
        assert_eq!(state, State { pen: None, eraser: true, pressed: 0 });
        let down = read(state, &ns(&tablet(CGEventType::LeftMouseDown, 0.5, (0.0, 0.0), 0.0)));
        assert_eq!(down.pen.map(|pen| pen.eraser), Some(true));
        let away = read(down, &ns(&proximity(false, NSPointingDeviceType::Eraser)));
        assert!(!away.eraser);
        let tip = read(away, &ns(&proximity(true, NSPointingDeviceType::Pen)));
        let down = read(tip, &ns(&tablet(CGEventType::LeftMouseDown, 0.5, (0.0, 0.0), 0.0)));
        assert_eq!(down.pen.map(|pen| pen.eraser), Some(false));
    }

    fn stationary(pressure: f64, tilt: (f64, f64)) -> Retained<NSEvent> {
        let event = CGEvent::new(None).expect("event");
        CGEvent::set_type(Some(&event), CGEventType::TabletPointer);
        CGEvent::set_location(Some(&event), CGPoint::new(40.0, 30.0));
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventPointPressure, pressure);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventTiltX, tilt.0);
        CGEvent::set_double_value_field(Some(&event), CGEventField::TabletEventTiltY, tilt.1);
        ns(&event)
    }

    #[test]
    fn a_tablet_point_without_motion_updates_the_pen_and_becomes_a_move_or_drag_where_it_is() {
        let point = stationary(0.75, (0.3, 0.0));
        assert_eq!(point.r#type(), NSEventType::TabletPoint);
        assert_eq!(read(State::default(), &point), State::default(), "no pen yet: a mouse stays a mouse");
        let down = read(State::default(), &ns(&tablet(CGEventType::LeftMouseDown, 0.25, (0.0, 0.0), 0.0)));
        assert_eq!((pressure(&down), down.pressed), (Some(0.25), 1));
        let pressed = read(down, &point);
        assert_eq!((pressure(&pressed), pressed.pen.map(|pen| pen.tilt_x), pressed.pressed), (Some(0.75), Some(27.0), 1));
        let drag = motion(&point, pressed.pressed).expect("a drag");
        assert_eq!((drag.r#type(), drag.subtype()), (NSEventType::LeftMouseDragged, NSEventSubtype::TabletPoint));
        assert_eq!(read(down, &drag), pressed, "the drag reads as the same pen");
        let at = |event: &NSEvent| event.CGEvent().map(|cg| CGEvent::location(Some(&cg))).map(|p| (p.x, p.y));
        assert_eq!(at(&drag), Some((40.0, 30.0)));
        let kinds = [0, 2, 4].map(|pressed| motion(&point, pressed).map(|event| (event.r#type(), event.subtype(), event.buttonNumber())));
        assert_eq!(
            kinds,
            [
                Some((NSEventType::MouseMoved, NSEventSubtype::TabletPoint, 0)),
                Some((NSEventType::RightMouseDragged, NSEventSubtype::TabletPoint, 1)),
                Some((NSEventType::OtherMouseDragged, NSEventSubtype::TabletPoint, 2)),
            ]
        );
        let up = read(pressed, &ns(&tablet(CGEventType::LeftMouseUp, 0.0, (0.0, 0.0), 0.0)));
        assert_eq!(up.pressed, 0);
        let middle = CGEvent::new_mouse_event(None, CGEventType::OtherMouseDown, CGPoint::new(40.0, 30.0), CGMouseButton::Center).expect("mouse event");
        assert_eq!(read(up, &ns(&middle)).pressed, 4);
    }
}
