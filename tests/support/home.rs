use std::path::PathBuf;
use std::process::Command;

pub struct Home(pub PathBuf);

impl Home {
    pub fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("hatago-home-{:032x}", rand::random::<u128>()));
        std::fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }

    pub fn cli(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_hatago"));
        command
            .env_clear()
            .env("HOME", &self.0)
            .env("TMPDIR", &self.0);
        command
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).unwrap();
    }
}
