use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::*;

struct Fixture(PathBuf);

impl Fixture {
    fn create() -> Self {
        static NEXT_FIXTURE: AtomicUsize = AtomicUsize::new(0);
        let sequence = NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed);
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("m22-assets-{}-{nonce}-{sequence}", std::process::id()));
        fs::create_dir_all(root.join("drawings/clean")).unwrap();
        fs::create_dir(root.join("outside")).unwrap();
        for name in [
            "drawings/白厄 原图.gif",
            "drawings/另一张.gif",
            "drawings/clean/nested.gif",
            "outside/local.gif",
        ] {
            fs::copy(pet(), root.join(name)).unwrap();
        }
        Self(root)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn installed_resources_supply_backdrops_mmd_and_avatars() {
    let fixture = Fixture::create();
    let root = fixture.0.join("assets");
    assert!(matches!(default_backdrops(&root, false), Backdrops::Unconfigured));
    let backdrops = root.join("backdrops");
    let mmd = root.join("characters/phainon/mmd");
    let avatar = root.join("characters/phainon/avatar/emotions");
    for directory in [&backdrops, &mmd, &avatar] { fs::create_dir_all(directory).unwrap(); }
    fs::copy(pet(), backdrops.join("landscape.gif")).unwrap();
    fs::copy(pet(), avatar.join("quiet.gif")).unwrap();
    fs::write(mmd.join("rig.json"), "{}").unwrap();
    let roots = Roots {
        characters: None,
        bundled: root.clone(),
        backdrops: default_backdrops(&root, false),
        custom_backdrops: RwLock::default(),
    };
    assert_eq!(roots.list_backdrops().unwrap(), ["landscape.gif"]);
    for file in ["backdrops/landscape.gif", "bundled/characters/phainon/mmd/rig.json",
                 "bundled/characters/phainon/avatar/emotions/quiet.gif"] {
        assert!(roots.open(&format!("{ASSET_ORIGIN}/{file}")).is_ok(), "{file}");
    }
}

fn pet() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("assets/characters/phainon/pixel/composer_pet/idle_1.gif")
}

fn check_rejection(roots: &Roots, path: &str, expected: Status) {
    assert_eq!(
        roots.open(&format!("{ASSET_ORIGIN}/{path}")).err(),
        Some(expected)
    );
}

#[test]
fn asset_scope_and_exact_file_use_the_approved_relative_path() {
    let fixture = Fixture::create();
    let authorized = fixture.0.join("drawings");
    let mut roots = Roots {
        characters: Some(authorized.clone()),
        bundled: pet().ancestors().nth(5).unwrap().to_owned(),
        custom_backdrops: RwLock::default(),
        backdrops: Backdrops::Directory {
            path: authorized.clone(),
            default: false,
        },
    };
    assert_eq!(
        roots.list_backdrops().unwrap(),
        ["另一张.gif", "白厄 原图.gif"]
    );
    let uri = format!("{ASSET_ORIGIN}/backdrops/%E7%99%BD%E5%8E%84%20%E5%8E%9F%E5%9B%BE.gif");
    let loaded = roots.open(&uri).ok().expect("已授权的真实 GIF");
    assert_eq!(loaded.mime, "image/gif");
    assert_eq!(loaded.size, fs::metadata(pet()).unwrap().len());
    let mut magic = [0; 3];
    (&loaded.file).read_exact(&mut magic).unwrap();
    assert_eq!(&magic, b"GIF");
    assert!(
        roots
            .open(&format!("{ASSET_ORIGIN}/characters/clean/nested.gif"))
            .is_ok()
    );
    assert!(
        roots
            .open(&format!(
                "{ASSET_ORIGIN}/bundled/characters/phainon/pixel/composer_pet/idle_1.gif"
            ))
            .is_ok()
    );
    check_rejection(&roots, "unknown/absent.gif", Status::NotFound);
    check_rejection(&roots, "bundled/pixel-room/denied.gif", Status::Forbidden);
    check_rejection(&roots, "backdrops/missing.gif", Status::NotFound);
    check_rejection(&roots, "backdrops/small.svg", Status::UnsupportedMediaType);
    check_rejection(&roots, "backdrops/%2e%2e/local.gif", Status::Forbidden);
    check_rejection(&roots, "backdrops/clean%2Fnested.gif", Status::Forbidden);
    check_rejection(&roots, "backdrops/clean%5Cnested.gif", Status::Forbidden);
    check_rejection(
        &roots,
        "backdrops/clean/nested.gif%3Astream",
        Status::Forbidden,
    );
    check_rejection(&roots, "backdrops/COM%C2%B9.gif", Status::Forbidden);
    check_rejection(&roots, "backdrops/bad%Q0.gif", Status::BadRequest);
    check_rejection(
        &roots,
        "backdrops/clean/nested.gif?key=1",
        Status::BadRequest,
    );

    roots.backdrops = Backdrops::File(authorized.join("白厄 原图.gif"));
    assert_eq!(roots.list_backdrops().unwrap(), ["白厄 原图.gif"]);
    assert!(roots.open(&uri).is_ok());
    check_rejection(
        &roots,
        "backdrops/%E5%8F%A6%E4%B8%80%E5%BC%A0.gif",
        Status::Forbidden,
    );
    check_rejection(&roots, "backdrops/clean/nested.gif", Status::Forbidden);
}

#[test]
fn asset_scope_rejects_reparse_points_hard_links_and_replacement() {
    let fixture = Fixture::create();
    let authorized = fixture.0.join("drawings");
    let outside = fixture.0.join("outside");
    let junction = authorized.join("junction");
    let output = Command::new("cmd.exe")
        .arg("/d")
        .arg("/c")
        .arg("mklink")
        .arg("/J")
        .arg(&junction)
        .arg(&outside)
        .output()
        .unwrap();
    assert!(output.status.success(), "{:?}", output.stderr);
    fs::hard_link(outside.join("local.gif"), authorized.join("alias.gif")).unwrap();
    let roots = Roots {
        characters: Some(junction.clone()),
        bundled: fixture.0.clone(),
        custom_backdrops: RwLock::default(),
        backdrops: Backdrops::Directory {
            path: authorized.clone(),
            default: false,
        },
    };
    check_rejection(&roots, "backdrops/junction/local.gif", Status::Forbidden);
    check_rejection(&roots, "backdrops/alias.gif", Status::Forbidden);
    check_rejection(&roots, "characters/unused/local.gif", Status::Forbidden);
    assert_eq!(
        roots.list_backdrops().unwrap(),
        ["另一张.gif", "白厄 原图.gif"]
    );

    let open = Directory::open(&authorized.join("clean")).unwrap();
    let held = open.file(&["nested.gif".into()]).unwrap();
    assert!(fs::rename(authorized.join("clean"), authorized.join("moved")).is_err());
    assert!(
        File::options()
            .write(true)
            .open(authorized.join("clean/nested.gif"))
            .is_err()
    );
    assert!(
        fs::rename(
            authorized.join("clean/nested.gif"),
            authorized.join("clean/moved.gif")
        )
        .is_err()
    );
    drop(held);
    drop(open);
    assert!(fs::rename(authorized.join("clean"), authorized.join("moved")).is_ok());
}
