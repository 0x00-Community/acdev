use std::path::PathBuf;

use acde_hostwin::{OpenRequest, SaveRequest};

fn text(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

fn texts(paths: Vec<PathBuf>) -> Vec<String> {
    paths.into_iter().map(text).collect()
}

fn portal() -> bool {
    cfg!(target_os = "linux") && !acde_hostwin::headless()
}

pub fn folder(title: &str) -> Result<Option<String>, String> {
    if let Some(answer) = acde_hostwin::preset_folder() {
        log::info!("choose folder {title:?}: using the preset answer {answer:?}");
        return Ok(answer.map(text));
    }
    if portal() {
        return acde::Portal.choose_folder(title);
    }
    acde_hostwin::choose_folder(title).map(|picked| picked.map(text))
}

pub fn open(request: OpenRequest) -> Result<Option<Vec<String>>, String> {
    if request.directory
        && let Some(answer) = acde_hostwin::preset_folder()
    {
        log::info!("open folder {:?}: using the preset folder answer {answer:?}", request.title);
        return Ok(answer.map(|path| vec![text(path)]));
    }
    if let Some(answer) = acde_hostwin::preset_open() {
        log::info!("open {:?}: using the preset answer {answer:?}", request.title);
        if let Some(paths) = &answer
            && paths.len() > 1
            && !request.multiple
        {
            return Err(format!("the preset answer has {} files but this chooser takes one", paths.len()));
        }
        return Ok(answer.map(texts));
    }
    if portal() {
        return acde::Portal.open_files(request);
    }
    acde_hostwin::open_files(request).map(|picked| picked.map(texts))
}

pub fn save(request: SaveRequest) -> Result<Option<String>, String> {
    if let Some(answer) = acde_hostwin::preset_save() {
        log::info!("save {:?}: using the preset answer {answer:?}", request.title);
        return Ok(answer.map(text));
    }
    if portal() {
        return acde::Portal.save_file(request);
    }
    acde_hostwin::save_file(request).map(|picked| picked.map(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_answer_given_beforehand_answers_a_folder_kind_open_request_and_leaves_file_requests_alone() {
        let folder = |title: &str| OpenRequest { title: title.into(), multiple: true, directory: true, ..OpenRequest::default() };
        acde_hostwin::answer_folder(Some(PathBuf::from("/tmp/a folder")));
        acde_hostwin::answer_open(Some(vec![PathBuf::from("/tmp/a.txt")]));
        assert_eq!(open(OpenRequest { title: "files".into(), ..OpenRequest::default() }), Ok(Some(vec!["/tmp/a.txt".into()])));
        assert_eq!(open(folder("folders")), Ok(Some(vec!["/tmp/a folder".into()])));
        acde_hostwin::answer_open(Some(vec![PathBuf::from("/tmp/b")]));
        assert_eq!(open(folder("an open answer still works")), Ok(Some(vec!["/tmp/b".into()])));
        acde_hostwin::answer_folder(None);
        assert_eq!(open(folder("cancelled")), Ok(None));
    }
}
