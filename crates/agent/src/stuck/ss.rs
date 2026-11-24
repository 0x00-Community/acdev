#[derive(Debug, PartialEq)]
pub struct Row<'a> {
    pub line: &'a str,
    pub local: Option<u64>,
    pub peer: Option<u64>,
}

fn inode(field: Option<&&str>) -> Option<u64> {
    field.and_then(|f| f.parse().ok()).filter(|n| *n != 0)
}

pub fn row(line: &str) -> Option<Row<'_>> {
    let fields: Vec<&str> = line.split_whitespace().collect();
    if !fields.first()?.starts_with("u_") {
        return None;
    }
    Some(Row { line, local: inode(fields.get(5)), peer: inode(fields.get(7)) })
}

fn owned(line: &str, pid: u32) -> bool {
    line.contains(&format!("pid={pid},"))
}

fn holders(line: &str) -> &str {
    line.find("users:").map_or("(no process: a socket of the kernel or of another namespace)", |at| &line[at..])
}

pub fn of(table: &str, pid: u32) -> Vec<String> {
    let rows: Vec<Row<'_>> = table.lines().filter_map(row).collect();
    let peer_of = |r: &Row<'_>| r.peer.and_then(|p| rows.iter().find(|o| o.local == Some(p)));
    rows.iter()
        .filter(|r| owned(r.line, pid))
        .map(|r| match peer_of(r) {
            Some(other) => format!("{}\n    peer {}: {}", r.line.trim(), other.local.unwrap_or(0), holders(other.line)),
            None => r.line.trim().to_string(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLE: &str = "Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process
u_str ESTAB  0      0      /run/user/1000/wayland-0 23456 * 23457 users:((\"acdes\",pid=812,fd=9))
u_str ESTAB  0      0      * 23457 * 23456 users:((\"files\",pid=900,fd=3))
u_seq ESTAB  0      0      * 31000 * 31001 users:((\"files\",pid=900,fd=5))
u_str ESTAB  0      0      * 40000 * 40001 users:((\"other\",pid=9000,fd=5))";

    #[test]
    fn a_row_has_its_own_and_its_peers_inode() {
        let row = row(TABLE.lines().nth(1).unwrap()).unwrap();
        assert_eq!((row.local, row.peer), (Some(23456), Some(23457)));
        assert_eq!(super::row(TABLE.lines().next().unwrap()), None);
    }

    #[test]
    fn only_the_pids_rows_with_who_holds_the_other_end() {
        let rows = of(TABLE, 900);
        assert_eq!(rows.len(), 2);
        assert!(rows[0].ends_with("peer 23456: users:((\"acdes\",pid=812,fd=9))"), "{}", rows[0]);
        assert!(!rows[1].contains("peer"), "{}", rows[1]);
        assert!(of(TABLE, 90).is_empty(), "pid=90 is not pid=900");
    }
}
