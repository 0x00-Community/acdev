#[cfg(target_os = "linux")]
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub const LINE: &str = concat!(
    "acdev-vm ",
    env!("CARGO_PKG_VERSION"),
    " (contract level ",
    env!("CONTRACT_LEVEL"),
    ", min level ",
    env!("MIN_CONTRACT_LEVEL"),
    ", protocol 1, target ",
    env!("BUILD_TARGET"),
    ")"
);

#[used]
static STAMP: &str = LINE;

pub fn line() -> &'static str {
    STAMP
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_version_contract_protocol_and_target() {
        assert_eq!(
            line(),
            format!(
                "acdev-vm {} (contract level {}, min level {}, protocol 1, target {})",
                env!("CARGO_PKG_VERSION"),
                env!("CONTRACT_LEVEL"),
                env!("MIN_CONTRACT_LEVEL"),
                env!("BUILD_TARGET")
            )
        );
        assert!(!line().contains('\n'));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_contract_levels_are_the_ones_the_agent_greets_the_manager_with() {
        assert_eq!(env!("CONTRACT_LEVEL").parse::<u32>().unwrap(), acde_wire::channel::API_LEVEL);
        assert_eq!(env!("MIN_CONTRACT_LEVEL").parse::<u32>().unwrap(), acde_wire::channel::MIN_API_LEVEL);
    }
}
