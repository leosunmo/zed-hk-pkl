# zed-hk

[Zed](https://zed.dev) support for [hk](https://hk.jdx.dev), the git hook and
linter manager:

- **Editor checks and formatting.** Runs `hk lsp`, so diagnostics and
  formatting come from the same steps as your commit hook and CI.
- **Editing `hk.pkl`.** A Pkl language (syntax highlighting) plus a Pkl language
  server that understands `amends "hk:/Config.pkl"` and
  `import "hk:/Builtins.pkl"`: type errors, hover docs, completion and
  go-to-definition for hk's config and builtins.

Status: personal extension, installed as a dev extension. It is not published
to the Zed registry. It bundles a Node proxy and its own Pkl language, which
Zed's publishing prerequisites would likely not accept as is.

## Two language servers

| Server    | Attached to | Purpose |
| --------- | ----------- | ------- |
| `hk`      | many languages, including Pkl | Runs your hook's checks on open/save files and formats with `check_diff` patches (`hk lsp`). |
| `pkl-lsp` | Pkl | Editing support for `hk.pkl` itself: type diagnostics, hover docs, completion. |

`hk lsp` does not help you write `hk.pkl`. For that the extension downloads
Apple's [pkl-lsp](https://github.com/apple/pkl-lsp) and registers an external
module reader named `hk` (`hk read`), the same mechanism hk uses for
`hk:/` URIs. This lets it resolve `amends "hk:/Config.pkl"` and
`import "hk:/Builtins.pkl"` from the installed hk, so unknown properties, type
mismatches and the docs of every step option are reported correctly.

Pkl LSP alone has two gaps with hk, so the extension runs it behind a small
Node script (`proxy/`, using the Node that Zed provides):

- Locations in `hk:/` modules come back as `pkl-lsp://` URIs, which Zed cannot
  open. The script writes hk's modules to a cache directory (once per hk
  version, read with `hk read`) and rewrites those URIs to the cached files, so
  go-to-definition works. Source links in hover text point at the matching tag
  of <https://github.com/jdx/hk> instead.
- `Builtins.go_fmt` and friends are untyped to Pkl LSP. Hover, completion and
  go-to-definition for them are completed from the builtin's own module
  (description, category, selected files, commands, mise tools).

If Node or `hk` cannot be found, Pkl LSP runs unwrapped and those two gaps
return.

## Requirements

- `hk` on the `PATH` Zed sees, or configured explicitly (see below).
- For `pkl-lsp`: Java 23 or newer on the `PATH`. Optionally the `pkl` CLI.

## Configuration

The server is attached to a list of common languages (see `extension.toml`).
To attach it to another language, add it to that language's `language_servers`:

```json
{
  "languages": {
    "Nix": { "language_servers": ["hk", "..."] }
  }
}
```

Use a specific binary, or pass extra flags such as `--slow`:

```json
{
  "lsp": {
    "hk": {
      "binary": {
        "path": "/path/to/hk",
        "arguments": ["lsp", "--slow"],
        "env": { "HK_PROFILE": "slow" }
      }
    }
  }
}
```

Pkl LSP settings go under `lsp.pkl-lsp.settings` as dotted keys, because Zed
answers the server's configuration requests by exact key. The defaults are
`pkl.externalModuleReaders` (the `hk` reader, running in the project root) and
`pkl.cli.path` (the `pkl` found on `PATH`):

```json
{
  "lsp": {
    "pkl-lsp": {
      "settings": { "pkl.cli.path": "/path/to/pkl" },
      "binary": { "path": "/path/to/java", "arguments": ["-jar", "/path/to/pkl-lsp.jar"] }
    }
  }
}
```

Setting `binary.path` replaces the whole default `java -jar pkl-lsp.jar` command.

`hk lsp` refuses to format a buffer that differs from the file on disk, and
Zed formats before it writes the file, so format on save is not expected to
work. Save, then run `Format Document` (or the `source.fixAll.hk` code action),
then save again. `hk lsp` is experimental; see
<https://hk.jdx.dev/editors.html> for its limitations.

## Making a builtin work well in the editor

`hk lsp` only formats with a step's `check_diff` and only places diagnostics
on the right line when the step sets `diagnostic_format`. Many builtins set
neither. The `mise` builtin, for example, only runs `mise fmt --check`, which
names the file but no line, so the finding lands on line 1 and nothing can be
formatted.

To fix that, keep the override in its own module and reference it from
`hk.pkl` with one line. [`examples/mise.pkl`](examples/mise.pkl) is a complete
example. It starts from the builtin (`(Builtins.mise) { ... }`), so the builtin's
`glob` still decides which files the step runs on; a bare `new Config.Step`
would run on every file. Save it as `hk/steps/mise.pkl` and change the step:

```pkl
import "hk/steps/mise.pkl" as mise

steps {
    ["mise"] = mise.step
}
```

The module cannot use `///` doc comments before its imports. Copy it from the
file rather than from a rendered page: a line wrapped by a viewer breaks both
the Pkl string indentation and the shell command, so every line in the example
is kept short.

For a private, uncommitted variant, put the same override in `hk.local.pkl`
(`amends "./hk.pkl"`), which hk prefers over `hk.pkl`. A user config
(`~/.config/hk/config.pkl`) cannot do this: it only adds steps the project does
not define, and project definitions win on a name collision.

## Development

Install via `zed: install dev extension` and select this directory.

Tasks (via [mise](https://mise.jdx.dev); `mise install` sets up Rust with the
`wasm32-wasip2` target, hk, pkl and Node):

```sh
mise run build   # compile the extension to WebAssembly
mise run lint    # rustfmt, clippy and a syntax check of proxy/*.js
mise run ci      # lint + build
```
