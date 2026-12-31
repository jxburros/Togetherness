# Togetherness tool setup

**71 selected tools · 69 workspace · 2 host**

The workspace is the isolated machine assigned to a project. The host runs Togetherness and handles online requests. Each tool has one execution location. A missing workspace tool stays unavailable until the workspace is ready.

## Implementation status in 0.28.0

All entries are in the picker. Checks and calls use the updated runner or the two host APIs. NumPy, Pint and NetworkX offer fixed operations when commands are off. Other workspace presets require command access. Readiness ranges from executable checks to sample operations and MCP discovery. The integration suite exercises paired Node.js, grants, offline state, selected output and cleanup. It does not certify the 69 installations. Go and Rust transfers and selected Python wheel bundles are available. Other applications and their data still need staging.

Runner 1.2.0 supports manual Go, Rust and Python bundle transfers. Large, explicitly named media and PDF outputs stream to separate host downloads with progress and size caps. Remaining work includes application-specific data and license setup, project version selection, broader bundle support and validation on a fully provisioned machine. MCP sessions last one invocation. Puppeteer uses one show database per run and queues writers. SQLite and DuckDB have per-agent working databases. Use explicit exports to share results.

## Adding tools in Settings

1. Open **Settings → Your tools → Add tools**. Default to the current workspace’s paired machine. If none is paired, offer **Add a machine** inline. Host tools remain available separately.
2. Search or check multiple names, then choose **Add selected**. Each row shows its kind, machine and status. No path, command, port or machine entry is needed for a detected installation.
3. Togetherness checks each tool on its assigned machine, fills in its settings and runs a small test. Show **Ready**, **Needs setup**, **Offline** or **Unsupported** with one next action for each exception.
4. Keep the existing per-run and per-agent choices. Adding a tool makes it available for selection. It does not grant every agent access.

## Tool catalog

Each row gets its own **Add** action. The last column describes the proposed automatic setup or readiness check. These are implementation requirements, not claims of tested compatibility.


### Your projects

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| Vixl | MCP server | Workspace | Use offline fonts and a run-local design folder |
| Writers Room | MCP server | Workspace | Sync the project journal between agent copies |
| ByAuthorX | MCP server | Workspace | Start headless and allow .byax outputs |
| Puppeteer | MCP server | Workspace | Use a run-local show database with one writer and JSON exports |
| Song Stencil | CLI | Workspace | Include score validation and conversion reports |
| CardSpoke | CLI | Workspace | Use a fresh notebook per run, never the personal profile |

### Research and packages

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| Web search | Search API | Host | Reuse a configured search provider or connect one |
| OpenAlex | Research API | Host | Use the OpenAlex endpoint and reuse a saved key or prompt once if needed |
| Package manager | Offline CLI | Workspace | Detect package formats from project files and use staged caches only |

### Math, data and simulation

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| Calc MCP | MCP server | Workspace | Check exact arithmetic |
| GNU Units MCP | MCP server | Workspace | Bundle the units database |
| Time MCP | MCP server | Workspace | Use the host’s time zone as the default |
| Pint | Python library | Workspace | Include unit definitions |
| NetworkX | Python library | Workspace | Check a sample shortest path |
| qsv | CLI | Workspace | Enable local CSV operations |
| DuckDB | Database CLI | Workspace | Include approved extensions offline |
| SQLite | Database CLI | Workspace | Use a run-local database |
| NumPy | Python library | Workspace | Check array operations |
| SciPy | Python library | Workspace | Resolve compatible NumPy binaries |
| Pandas | Python library | Workspace | Use the managed Python environment |
| Polars | Python library | Workspace | Match the machine’s CPU features |
| Matplotlib | Python library | Workspace | Use a headless PNG renderer |
| MCP Visual Chart | MCP server | Workspace | Disable viewer launch and constrain chart output paths |
| SimPy | Python library | Workspace | Run a sample event |
| PyBullet | Python library | Workspace | Use headless physics mode |
| OpenSpiel | Python library | Workspace | Load a bundled sample game |

### Graphics and games

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| Graphviz | CLI | Workspace | Include the dot renderer and fonts |
| Mermaid MCP | MCP server | Workspace | Check syntax using bundled references |
| Mermaid CLI | CLI | Workspace | Reuse workspace Chromium for rendering |
| OpenCV | Python library | Workspace | Use the headless build |
| Blender | Application / CLI | Workspace | Use background rendering with CPU fallback |
| OpenSCAD | Application / CLI | Workspace | Test a headless mesh export |
| FreeCAD | Application / CLI | Workspace | Detect the console executable and test a model export |
| Godot | Game engine | Workspace | Match offline export templates to the engine version |

### Audio and video

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| FFmpeg | CLI | Workspace | Include ffprobe and report available codecs |
| SoX | CLI | Workspace | Check local audio formats |
| FluidSynth | Synthesizer CLI | Workspace | Locate a licensed SoundFont or ask for one file |

### Documents and language

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| Microsoft MarkItDown | MCP server | Workspace | Accept workspace files only and disable URL retrieval |
| Vale | CLI | Workspace | Bundle a default local style |
| LanguageTool | Local service | Workspace | Use a private workspace process and bundled language data |
| Hunspell | CLI | Workspace | Select a dictionary from the project language |
| WordNet | Lexical database | Workspace | Bundle corpus data and a local lookup adapter |
| Pandoc | CLI | Workspace | Enable local format conversion |
| PyMuPDF | Python library | Workspace | Check text extraction on a sample PDF |
| Tesseract | OCR CLI | Workspace | Preload language data for the default language |
| LaTeX | Typesetting CLI | Workspace | Use an offline TeX distribution with automatic downloads disabled |
| Typst | Typesetting CLI | Workspace | Cache fonts and approved packages |
| Calibre | CLI | Workspace | Detect ebook-convert and use a temporary profile |
| Apache Tika | Java CLI | Workspace | Include a compatible Java runtime and local parsers |

### Development and testing

| Tool | Kind | Machine | Automatic setup or check |
|---|---|---|---|
| Bash | Shell | Workspace | Detect Bash inside the runner environment |
| PowerShell | Shell | Workspace | Detect pwsh and launch without profiles |
| Python | Runtime | Workspace | Create an isolated environment from offline wheels |
| Node.js | Runtime | Workspace | Separate project execution from the runner’s own Node installation |
| Rust | Toolchain | Workspace | Include rustc, Cargo and the offline crate cache |
| Go | Toolchain | Workspace | Use the staged module cache with network lookups disabled |
| .NET | SDK / runtime | Workspace | Match project SDK requirements and use a local NuGet feed |
| GCC | Compiler | Workspace | Include matching headers and linker |
| Clang | Compiler | Workspace | Include compatible system libraries and linker |
| Git | Version control CLI | Workspace | Initialize disposable local history without host remotes or credentials |
| Playwright | Browser automation | Workspace | Match browser binaries to the installed Playwright release |
| Chromium | Browser | Workspace | Launch headless with a fresh profile and browser sandbox enabled |
| pytest | Python test runner | Workspace | Install into the project environment |
| Vitest | Node test runner | Workspace | Use the project’s locked version if available |
| Tree-sitter | Parser library | Workspace | Bundle grammars for detected project languages |
| Ruff | CLI | Workspace | Check and format Python files |
| Biome | CLI | Workspace | Detect the workspace platform binary |
| Prettier | CLI | Workspace | Use local formatters and staged plugins |
| ShellCheck | CLI | Workspace | Check a sample shell script |
| JSON Schema validator | Validator library | Workspace | Use Ajv with local schema references |
| axe-core | Browser library | Workspace | Inject into a workspace test page through Playwright |
| Lighthouse | CLI | Workspace | Audit a workspace-local page using Chromium |

## Changes to Togetherness

### 1. Expand the existing tool picker

Generalize the existing **Add Vixl** shortcut into a searchable catalog. Keep **Custom tool** for manual configuration. Store one versioned definition per row with its fixed location, supported platforms, detection rules, dependencies, launch or import instructions, offline setup method and readiness test. Keep installed versions and paths separate for each machine.

- **Already installed** — detect the executable or package on the target machine. Prefer the project’s compatible pinned version. Prompt for a choice only if detection is ambiguous.
- **Missing** — offer **Prepare offline bundle** for supported packages. Combine shared dependencies into one transfer. If an application needs a separate installer or license, offer **Show setup instructions** and **Check again**. A workspace file picker must browse the workspace machine.
- **Online account needed** — reuse a saved connection. Ask only for missing provider details or a key. Keep credentials on the host.
- **Existing users** — retain existing custom installations and permissions. Offer **Set up on workspace** for existing host tools such as Vixl. Verify the new installation before switching future runs. Never silently move an existing registration.

### 2. Run tools on the correct machine

Extend the paired runner with inventory, setup, health checks and invocation. The host resolves the tool ID to its assigned machine before every call, including discovery and testing. Agents cannot supply an alternative machine or launch command through a catalog entry. Bind each run to its starting configuration. Record tool, machine, version and result in the existing activity log.

| Interface | Runner change |
|---|---|
| MCP | Launch the server on the workspace over standard input and output. Relay tool descriptions and calls through the runner. Stop it when its run ends. |
| CLI, app or runtime | Provide tested launch presets and approved working directories. Use headless execution where available. Report unsupported GUI-only operations. |
| Library or framework | Make the package available to the correct runtime and provide a short usage example on demand. If arbitrary execution is disabled, expose only explicitly implemented operations. |
| Service or browser | Keep processes local to the workspace for the run. Return screenshots, reports or exports through the runner. Stop child processes at cleanup. |
| Host API | Add separate search and OpenAlex actions alongside the existing page reader. Honor the run’s web permissions. Return source links and results without passing credentials to the workspace. |

An unrestricted shell can use installed software even when its catalog entry is hidden. Enforce exclusive access with separate execution environments when needed.

### 3. Support offline installation

Extend **Settings → Libraries** and its existing Go and Rust transfer flow. Let the catalog call it directly so users do not have to configure dependencies twice.

1. The workspace reports OS, architecture, runtime versions and missing dependencies. The host prepares a compatible bundle with pinned versions, checksums and required data files. It never runs workspace installers or build scripts.
2. Send the bundle over the paired runner connection or export it for manual transfer. Verify it on the workspace before installation. Install and test there with network access disabled.
3. Keep reusable package caches separate from disposable run files. Report missing dependencies by name. Never fall back to an online install or host execution.

The **Package manager** entry runs on the workspace. Fetching approved files is a separate host function. The existing paired runner needs a communication link. If networking is completely disabled, live workspace calls require a non-network transport. Manual bundle transfer alone only handles setup.

### 4. Preserve shared work

Reuse per-agent working copies, blocked-file rules, conflict checks and revision history. Import only requested outputs from the run directory after validating paths, file types and sizes. Keep builds, caches and temporary profiles on the workspace. Support large renders through explicit export with a visible size limit and progress. Never auto-open returned programs.

For applications with a single project database, serialize writes through one workspace process or exchange project exports. Do not merge separate database copies as ordinary files. For Writers Room, preserve the existing journal format.

## Acceptance checks

- All 71 catalog entries can be added individually or in bulk. A repeat add does not create duplicates.
- On a prepared machine, each entry passes a representative offline test without typed configuration, apart from the two host APIs.
- Disconnecting the workspace leaves host research usable and disables workspace calls without starting local substitutes.
- A missing dependency, invalid credential or unsupported platform affects only the relevant entries and offers a specific recovery action.
- Two agents can produce and retrieve separate outputs without overwriting each other. Ending the run stops services and removes disposable files.

## Existing implementation references

[Your tools](https://github.com/jxburros/Togetherness#your-tools) · [Machine runner and package transfer](https://github.com/jxburros/Togetherness#running-commands-on-a-machine) · [Web access](https://github.com/jxburros/Togetherness#reading-on-the-internet)

