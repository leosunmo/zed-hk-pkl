mod pkl_lsp;

use zed_extension_api::{
    self as zed, LanguageServerId, Result, Worktree,
    serde_json::Value,
    settings::{CommandSettings, LspSettings},
};

const HK_SERVER_ID: &str = "hk";
const PKL_LSP_SERVER_ID: &str = "pkl-lsp";

struct HkExtension {
    pkl_lsp: pkl_lsp::PklLsp,
}

fn lsp_settings(language_server_id: &LanguageServerId, worktree: &Worktree) -> Option<LspSettings> {
    LspSettings::for_worktree(language_server_id.as_ref(), worktree).ok()
}

fn binary_env(binary_settings: &Option<CommandSettings>) -> Vec<(String, String)> {
    binary_settings
        .as_ref()
        .and_then(|binary| binary.env.clone())
        .map(|env| env.into_iter().collect())
        .unwrap_or_default()
}

fn hk_command(language_server_id: &LanguageServerId, worktree: &Worktree) -> Result<zed::Command> {
    let binary_settings = lsp_settings(language_server_id, worktree).and_then(|s| s.binary);

    let args = binary_settings
        .as_ref()
        .and_then(|binary| binary.arguments.clone())
        .unwrap_or_else(|| vec!["lsp".to_string()]);
    let env = binary_env(&binary_settings);

    let command = match binary_settings.and_then(|binary| binary.path) {
        Some(path) => path,
        None => worktree.which(HK_SERVER_ID).ok_or_else(|| {
            "`hk` was not found in PATH. Install it (https://hk.jdx.dev) or set \
             `lsp.hk.binary.path` in your Zed settings."
                .to_string()
        })?,
    };

    Ok(zed::Command { command, args, env })
}

impl zed::Extension for HkExtension {
    fn new() -> Self {
        Self {
            pkl_lsp: pkl_lsp::PklLsp::default(),
        }
    }

    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<zed::Command> {
        match language_server_id.as_ref() {
            PKL_LSP_SERVER_ID => self.pkl_lsp.command(language_server_id, worktree),
            _ => hk_command(language_server_id, worktree),
        }
    }

    fn language_server_initialization_options(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<Value>> {
        Ok(lsp_settings(language_server_id, worktree)
            .and_then(|settings| settings.initialization_options))
    }

    fn language_server_workspace_configuration(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<Value>> {
        let user_settings =
            lsp_settings(language_server_id, worktree).and_then(|settings| settings.settings);
        match language_server_id.as_ref() {
            PKL_LSP_SERVER_ID => Ok(Some(pkl_lsp::workspace_configuration(
                worktree,
                user_settings,
            ))),
            _ => Ok(user_settings),
        }
    }
}

zed::register_extension!(HkExtension);
