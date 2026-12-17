use std::fs;

use zed_extension_api::{
    self as zed, LanguageServerId, Result, Worktree,
    serde_json::{Value, json},
    settings::LspSettings,
};

const REPOSITORY: &str = "apple/pkl-lsp";
const DIR_PREFIX: &str = "pkl-lsp-";
const PROXY_DIR: &str = "proxy";

#[derive(Default)]
pub struct PklLsp {
    cached_jar_path: Option<String>,
}

impl PklLsp {
    pub fn command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<zed::Command> {
        let binary_settings = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
            .ok()
            .and_then(|settings| settings.binary);

        let env: Vec<(String, String)> = binary_settings
            .as_ref()
            .and_then(|binary| binary.env.clone())
            .map(|env| env.into_iter().collect())
            .unwrap_or_default();

        if let Some(path) = binary_settings.as_ref().and_then(|b| b.path.clone()) {
            let args = binary_settings
                .and_then(|binary| binary.arguments)
                .unwrap_or_default();
            return Ok(zed::Command {
                command: path,
                args,
                env,
            });
        }

        let java = worktree.which("java").ok_or_else(|| {
            "`java` (version 23 or newer) was not found in PATH, and Pkl LSP needs it. \
             Install a JDK or set `lsp.pkl-lsp.binary.path` in your Zed settings."
                .to_string()
        })?;
        let jar = self.jar_path(language_server_id)?;

        let java_args = vec![
            "--sun-misc-unsafe-memory-access=allow".to_string(),
            "-jar".to_string(),
            jar,
        ];

        if let Some(command) = proxy_command(worktree, &java, &java_args, &env) {
            return Ok(command);
        }

        Ok(zed::Command {
            command: java,
            args: java_args,
            env,
        })
    }

    fn jar_path(&mut self, language_server_id: &LanguageServerId) -> Result<String> {
        if let Some(path) = &self.cached_jar_path
            && fs::metadata(path).is_ok_and(|stat| stat.is_file())
        {
            return Ok(path.clone());
        }

        zed::set_language_server_installation_status(
            language_server_id,
            &zed::LanguageServerInstallationStatus::CheckingForUpdate,
        );

        let release = match zed::latest_github_release(
            REPOSITORY,
            zed::GithubReleaseOptions {
                require_assets: true,
                pre_release: false,
            },
        ) {
            Ok(release) => release,
            Err(error) => {
                return match find_existing_jar() {
                    Some(path) => {
                        self.cached_jar_path = Some(path.clone());
                        Ok(path)
                    }
                    None => Err(format!(
                        "failed to fetch the latest Pkl LSP release: {error}"
                    )),
                };
            }
        };

        let asset_name = format!("pkl-lsp-{}.jar", release.version);
        let asset = release
            .assets
            .iter()
            .find(|asset| asset.name == asset_name)
            .ok_or_else(|| format!("no asset found matching {asset_name:?}"))?;

        let version_dir = format!("{DIR_PREFIX}{}", release.version);
        let jar_path = format!("{version_dir}/pkl-lsp.jar");

        if !fs::metadata(&jar_path).is_ok_and(|stat| stat.is_file()) {
            zed::set_language_server_installation_status(
                language_server_id,
                &zed::LanguageServerInstallationStatus::Downloading,
            );
            fs::create_dir_all(&version_dir)
                .map_err(|e| format!("failed to create directory: {e}"))?;
            zed::download_file(
                &asset.download_url,
                &jar_path,
                zed::DownloadedFileType::Uncompressed,
            )
            .map_err(|e| format!("failed to download Pkl LSP: {e}"))?;
            remove_outdated_versions(&version_dir);
        }

        let absolute = absolute_path(&jar_path)?;
        self.cached_jar_path = Some(absolute.clone());
        Ok(absolute)
    }
}

const PROXY_FILES: [(&str, &str); 5] = [
    ("proxy.js", include_str!("../proxy/proxy.js")),
    ("enrich.js", include_str!("../proxy/enrich.js")),
    ("modules.js", include_str!("../proxy/modules.js")),
    ("hk_reader.js", include_str!("../proxy/hk_reader.js")),
    ("msgpack.js", include_str!("../proxy/msgpack.js")),
];

/// Wraps the server in a Node script that makes hk's modules openable in Zed
/// and documents builtins. Returns `None` (so the server runs unwrapped) when
/// Node or hk is unavailable.
fn proxy_command(
    worktree: &Worktree,
    java: &str,
    java_args: &[String],
    env: &[(String, String)],
) -> Option<zed::Command> {
    let node = zed::node_binary_path().ok()?;
    let hk = worktree.which("hk")?;

    fs::create_dir_all(PROXY_DIR).ok()?;
    for (name, source) in PROXY_FILES {
        fs::write(format!("{PROXY_DIR}/{name}"), source).ok()?;
    }

    let mut args = vec![
        absolute_path(&format!("{PROXY_DIR}/proxy.js")).ok()?,
        hk,
        absolute_path("hk-modules").ok()?,
        java.to_string(),
    ];
    args.extend(java_args.iter().cloned());

    Some(zed::Command {
        command: node,
        args,
        env: env.to_vec(),
    })
}

fn absolute_path(relative: &str) -> Result<String> {
    let current_dir =
        std::env::current_dir().map_err(|e| format!("failed to get working directory: {e}"))?;
    Ok(current_dir.join(relative).to_string_lossy().to_string())
}

fn find_existing_jar() -> Option<String> {
    fs::read_dir(".").ok()?.flatten().find_map(|entry| {
        let jar = entry.path().join("pkl-lsp.jar");
        let is_versioned = entry.file_name().to_string_lossy().starts_with(DIR_PREFIX);
        if is_versioned && jar.is_file() {
            absolute_path(&jar.to_string_lossy()).ok()
        } else {
            None
        }
    })
}

fn remove_outdated_versions(keep: &str) {
    let Ok(entries) = fs::read_dir(".") else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(DIR_PREFIX) && name != keep {
            fs::remove_dir_all(entry.path()).ok();
        }
    }
}

/// Settings Pkl LSP reads through `workspace/configuration`. Zed answers each
/// requested section by looking up that exact string as a top-level key, so the
/// keys here are dotted (`pkl.externalModuleReaders`) rather than nested.
///
/// The `hk` module reader lets Pkl LSP resolve `amends "hk:/Config.pkl"` by
/// running `hk read`. User settings win over these defaults.
pub fn workspace_configuration(worktree: &Worktree, user_settings: Option<Value>) -> Value {
    let hk = worktree.which("hk").unwrap_or_else(|| "hk".to_string());
    let mut defaults = json!({
        "pkl.externalModuleReaders": {
            "hk": {
                "executable": hk,
                "arguments": ["read"],
                "workingDir": worktree.root_path(),
            }
        }
    });
    if let Some(pkl) = worktree.which("pkl") {
        defaults["pkl.cli.path"] = json!(pkl);
    }
    if let Some(user_settings) = user_settings {
        merge(&mut defaults, user_settings);
    }
    defaults
}

fn merge(base: &mut Value, overlay: Value) {
    match (base, overlay) {
        (Value::Object(base), Value::Object(overlay)) => {
            for (key, value) in overlay {
                merge(base.entry(key).or_insert(Value::Null), value);
            }
        }
        (base, overlay) => *base = overlay,
    }
}
