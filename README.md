# GitFiler

**See how a codebase fits together.** GitFiler turns any GitHub repository into an interactive map of its folders, files and functions, and the links between them: imports, calls, inheritance, data files and calls between languages.

It runs entirely in your browser. There is no server, no account and no install.

**[▶ Try it live](https://lhosk.github.io/GitFiler/#repo=lhosk/EUSTASS)** &nbsp;·&nbsp; [Open the app](https://lhosk.github.io/GitFiler/)

![Files view: every file inside its folder, with the links between them](docs/files-view.png)

## Why I built it

GitFiler was inspired by [GitDiagram](https://gitdiagram.com), which turns a GitHub repo into a diagram. I liked the idea, but the result showed too many things at once, and its structure didn't match how I think about a codebase. I also wanted to look at the same code from different angles, and one fixed diagram couldn't do that:

- **by folder**: just the folders, and how they link
- **by file**: files inside their folders
- **by function**: every function and what it calls
- **by file type**: only the `.py` files, or only the `.cpp` files
- **by layer**: start from one function and follow what it depends on, one level at a time

GitFiler is my take on it. You choose what's on the map, and you can move between views without losing your place.

## What it does

Paste a repo (`owner/repo` or any GitHub URL) and GitFiler downloads it, parses the code and lays it out as a diagram you can explore.

- **Folders / Files / Functions switches.** Turn on what you want boxes for, in any mix:
  - **Folders only:** folders inside folders.
  - **Folders + Files:** files inside their folders.
  - **All three:** functions inside their files, inside their folders.
- **Layers view.** Pick a function or file and follow what it depends on, layer by layer, and what depends on it.
- **Lines by type.** Calls, imports/includes, inheritance, references, "creates", data files a script reads, and bindings between languages (e.g. Python calling C++ through pybind11). Each line type has its own color and can be hidden from the legend.
- **Explorer.**
  - Tick or untick folders and files to show or hide them.
  - Open or close a folder in the tree and it opens or closes on the map too.
- **Libraries.** See which external libraries the code uses, and light up everything that uses one.
- **Types.** Highlight or filter by file type (`.cpp`, `.py`, `.csv` …).
- **Insights.** Lists the most-used and longest functions, hub files, dependency cycles, possibly unused code and entry points.
- **Arrange it your way.**
  - Drag boxes and the lines re-route themselves.
  - Drop one box onto another to swap them.
  - Fold folders and files.
  - Every change is saved per repo and can be undone.
- **Search** across files, functions and libraries.
- **Export:**
  - **Images:** SVG, PNG.
  - **Diagram formats:** Mermaid, Graphviz DOT.
  - **Data and reports:** the graph as JSON, or a Markdown report of the repo.
- **Open a local folder** instead of a GitHub repo. Its files never leave your computer.
- **Works on phones and tablets:**
  - pinch to zoom, drag to move around
  - tap a box to see its details, double-tap it to open its Layers view
  - hold a box to move it, or let go for its menu
- **Shareable links.** Every repo has its own link (`…/#repo=owner/name`), so you can open repos in new tabs or send them to someone.

| Folders view | Layers view |
|---|---|
| ![Folders inside folders, with the links between them](docs/folders-view.png) | ![One function in the middle, what it uses to the right, what uses it to the left](docs/layers-view.png) |

## Languages

GitFiler reads functions, classes and the links between them for:

| Group | Languages |
|---|---|
| C family | C, C++, Objective-C |
| Python | Python, Jupyter notebooks |
| JavaScript family | JavaScript, TypeScript, Vue, Svelte, Astro |
| JVM, .NET and compiled | Java, Kotlin, Scala, Groovy, C#, Go, Rust, Swift, Dart, PHP |
| Scripting and scientific | Ruby, Lua, Shell, Perl, Julia, R, MATLAB |

Other files, such as data, config and docs, still appear on the map, with lines to the code that uses them.

## How it works

1. **Fetch.** It downloads the repo's files from GitHub, or from the jsDelivr mirror. The files are cached in your browser (IndexedDB), so opening a repo a second time is fast.
2. **Parse.** Hand-written tokenizers and parsers for each language find files, functions, classes, imports and calls.
3. **Resolve.** It works out which function a call actually goes to, using the imports, scopes, classes and headers in each language. Links it can only guess are marked as *probable*.
4. **Lay out.** Diagrams are laid out with [ELK](https://www.eclipse.org/elk/) (the Eclipse Layout Kernel, in a Web Worker). Lines are routed through the gaps between boxes.
5. **Draw.** The diagram is an SVG that you can pan, zoom, drag and edit.

It is plain JavaScript with no framework and no build step: just `index.html`, the scripts and a stylesheet.

**Limits.** The analysis is static and rule-based, not a compiler. Calls made through dynamic dispatch, reflection or generated code can be missed or only marked as probable.

## Run it yourself

Either use the [live version](https://lhosk.github.io/GitFiler/), or:

```bash
git clone https://github.com/lhosk/GitFiler.git
```

then open `index.html` in a modern browser (Chrome, Edge or Firefox). It works straight from the file, with no server needed.

**GitHub limits.** Without logging in, GitHub allows about 60 API requests per hour from one connection. For heavy use or private repos, add a GitHub token in **Settings**. The token is stored only in your browser and is only sent to GitHub.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `1` `2` `3` | Folders / Files / Functions on or off |
| `4` or `L` | Layers view |
| `F` | Fit to screen |
| `/` | Search |
| `Del` | Hide the selection |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `?` | Help |

## Project layout

```
index.html        the app page
css/              styles and themes
js/core/          helpers, tokenizer, built-in knowledge of common libraries
js/lang/          parsers for each language family
js/analysis/      fetching repos, resolving imports and calls
js/graph/         building the views, layout, line routing
js/ui/            diagram canvas, panels, export
vendor/           ELK layout engine (elkjs)
```

## Credits

Diagram layout by [elkjs](https://github.com/kieler/elkjs) (Eclipse Layout Kernel), used unmodified under EPL-2.0. See [vendor/ELK-LICENSE.md](vendor/ELK-LICENSE.md).
