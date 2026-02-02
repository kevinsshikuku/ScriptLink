# Desktop Script Writing + Reference Linking App
*A single source of direction for the entire project (offline-first).*

## 0. Executive summary
You are building a **desktop script-writing application** that lets creators **write/edit scripts** and **link specific script selections** (a word / phrase / sentence / any highlighted text) to **reference materials** needed later during video production/editing (images, videos, audio, URLs, notes, and in-app sketches). The app is **offline**, stores scripts in a **user-chosen folder**, keeps **metadata/assets in app data** to keep script folders clean, and supports **exporting** the script and a **link report checklist** (plus optional project export for portability).

Tech stack target: **Electron + React**.

---

## 1. Core goals (what the app must do)
### 1.1 Script editing
- Should be able to **edit scripts**.
- A user can:
  - come in with a **new script** and **paste**,
  - **write and edit scripts** inside the app,
  - **open an already written script** from a file folder.

### 1.2 Link script sections to video-editing resources
Primary problem to solve:
- While writing a script, a user might decide that *sentence 3 of paragraph 1* should use a **specific image** (or other asset), but later **forget** to use that image.
- The app must let the user **highlight** a sentence/phrase/word and link it to:
  1. **An image/file asset**
  2. **A note**
  3. **A URL/link to a reference image** (or any reference URL)

Required UX detail:
- When text is highlighted, the user is given **dropdown options** to either:
  - link an image/file,
  - leave a note,
  - paste a link (URL) to a reference.

### 1.3 Two-panel layout (script left, references right)
- The script should be on the **left column/panel**.
- Reference material should be on the **right**.
- Clicking on a **linked sentence/phrase/word** in the script should open the **associated material** on the right.

### 1.4 Offline-first
- The app should **work offline**.
- Everything should be managed **offline**.

### 1.5 Project-based storage and organization
- Edited scripts are **automatically saved** to a file in a **chosen folder**.
- Other assets linked to the script (images, links, videos, MS Paint-style sketches) should be:
  - stored in **app data** (not in the user’s script folder),
  - **well organized** and keyed to the script file path.

### 1.6 Entry actions in the app
On the app, a user should be able to:
- **Start new script**,
- **Open an existing script file** from storage,
- **Import a project bundle** (shareable file that restores metadata + assets).

### 1.7 Conversion / export
- The scripts should be able to be **converted to any format when needed**.
- Export workflows are detailed later (PDF/DOCX/MD/TXT + link report checklist).

---

## 2. MVP build plan (practical sequence)
### MVP 1 — “Editor + projects + notes”
- Two-panel layout
- New/Open project folder
- Load/save `script.txt`
- Create links as **notes only** tied to **text selection**
- Click highlight → show note on right
- Autosave + basic backup

### MVP 2 — “Assets”
- Link selection to file (image/video/audio/any)
- Copy into `/assets` and reference by **relative path**
- Right panel previews:
  - images (preview)
  - video/audio (basic player)
  - generic files (open in OS)

### MVP 3 — “Sketch tool”
- Simple canvas
- Save PNG into `/assets/sketches`
- Link sketch to selected text
- Preview sketch on right

### MVP 4 — “Robustness + search”
- Link repair logic after edits
- “Unresolved links” queue
- Search in script + filter linked items
- Status workflow (planned/used/done) + warnings

### MVP 5 — “Exports”
- Export to PDF/DOCX/MD
- Export “link report” (a checklist of all assets and statuses)

---

## 3. Features that will make it feel pro (still offline)
### 3.1 Link and asset management
- Link list panel: all links, sortable by status/tag/type
- Asset reuse: allow linking the same asset to multiple script segments
- Broken asset detection: if a file is missing, show it immediately
- Project portability: export/import a project bundle (zip) for moving between computers

### 3.2 Keyboard-first linking & navigation
- `Ctrl+L` → link selection
- `Ctrl+Shift+F` search
- `Ctrl+S` manual save (even though autosave exists)

---

## 4. Robust core workflows

### 4.1 Core objects (what your app really manages)
Keep primitives small so workflows stay predictable.

#### Project
A script file in the user’s folder plus an app-data root containing:
- the manifest (metadata + links)
- assets (images/video/audio/sketches/etc.)
- exports + backups

#### Script document
A text file (e.g. `script.md` / `script.txt` / `script.fountain`) plus editor state.

#### Link (a.k.a. “annotation”)
A binding between a script selection and one or more items:
- Note (text)
- URL reference
- File asset (local, stored under `/assets`)
- Sketch (generated in-app, stored under `/assets/sketches`)

#### Asset
A file in the project folder, tracked with:
- relative path
- type (image/video/audio/other)
- optional hash (dedupe + move detection)
- status (planned/used/done)
- tags

---

## 5. Storage layout (clean scripts folder + app data)
A structure that scales and keeps the user’s script folder clean:

```
/UserScripts/
  Birds.txt
  Mammals.txt

/AppData/projects/<hash>/
  project.json (or project.db later)
  /assets/
    /images/
    /video/
    /audio/
    /sketches/
    /other/
  /exports/
  /backups/ (timestamped snapshots)
```

**Design rule:** the script file stays in the user’s chosen folder; all metadata/assets/backups/exports live in app data. Use a project export flow to create a portable bundle when needed.

---

## 6. Two-panel UI workflows (left script, right references)
### 6.1 Right panel modes (make the UX feel “pro”)
Right panel should have **tabs** (or segmented control):

1. **Selection** (what’s linked to the current highlight)
2. **All Links** (sortable list)
3. **Unresolved** (action queue)
4. **Assets** (library browser)

This keeps navigation predictable and avoids “where did my stuff go?”

---

## 7. Core workflows (end-to-end)

### A) Create / Open Script
**Entry screen buttons:**
- New Script
- Open Script File
- Import Project (bundle share file)

#### New Script flow
1. Choose folder location + name
2. App creates the script file in that folder and initializes app-data metadata
3. Opens editor

#### Open Script flow
1. Pick script file
2. If app metadata exists → load full project
3. If only a script exists → “Initialize project metadata?” (non-destructive)

#### Robustness behaviors
- If script missing: show error + allow relink to a script file
- If assets missing: load project anyway, mark missing assets in Unresolved

---

### B) Write / Edit Script (autosave-first)
#### In-editor behaviors
- Normal typing/editing
- Undo/redo
- Spellcheck optional later

#### Autosave
- Save script and metadata on a debounce (e.g. **500–1500ms** after typing stops)
- Write strategy: **safe write** (write temp → rename) to avoid corruption on crash

#### Backup
- Rolling snapshots (e.g. **every 10 minutes** or on major edits)
- Stored under `/backups/` with timestamps

---

### C) Link selection → create an annotation (signature workflow)
#### Trigger
- Highlight text → `Ctrl+L` (or context menu: “Link selection…”)

#### Link dialog (single entry point, multiple outcomes)
Dropdown or tabs:
1. Add Note
2. Add URL
3. Attach File Asset
4. Create Sketch

Each created item becomes a **card** in the right panel.

#### Immediate feedback
- The selected text becomes highlighted (decoration)
- Clicking the highlight shows all linked cards on the right

#### Multi-link
- Allow multiple cards per selection (e.g., 1 note + 2 images + 1 video)
- Support “one selection → many resources” as the default mental model

---

### D) Click highlighted text → reveal associated material (fast review loop)
#### Click behavior
- Left: cursor moves to the selection
- Right: shows the linked cards (Selection tab)

#### Card actions
- Open / preview
- Mark status: planned → used → done
- Add tags
- “Jump to selection”
- Remove link (does not delete asset by default)
- “Reveal in folder” (OS file explorer)

---

### E) Add assets (ingest + organization)
#### Attach File Asset flow
1. User picks a file from disk
2. App offers:
   - Copy into project (**recommended default**)
   - (Optional later) “Link without copying” (less portable)
3. App places it in `/assets/<type>/`
4. Stores relative path in metadata

#### Collision policy
- If filename exists: auto-rename (e.g., `image (2).png`) or hash-based naming

#### Dedupe policy (nice-to-have but very “pro”)
- Compute hash; if already exists, offer “Reuse existing asset”

---

### F) Unresolved workflow (prevents “I forgot to use that image”)
This is where the app becomes a production tool.

#### Unresolved queue should include
- Missing files (asset path not found)
- Broken anchors (selection can’t be found in script anymore)
- Status still “planned” past some threshold (optional)
- “Reference only” URLs without confirmation (optional)

#### User actions
- Click unresolved item → jump to selection
- Repair link (choose correct match)
- Relink asset (pick new file)
- Mark as intentionally unused (“won’t use”)

---

## 8. The hard part: robust link anchoring after edits
### 8.1 Problem statement
If you store only `(startOffset, endOffset)`, links break as soon as the user inserts text above. You want anchors that survive edits.

### 8.2 A practical “robust enough” anchor model (works well in MVP)
Store:
- `selectedText` (exact string)
- `startOffset` / `endOffset` (for speed)
- `prefixContext` (e.g. **20–50 chars** before selection)
- `suffixContext` (**20–50 chars** after)
- optional `paragraphId` if you can assign one

On load or after major edits:
1. Try offsets first
2. If mismatch:
   - search for `selectedText`
   - disambiguate using prefix/suffix context similarity
3. If still not found → mark as broken (Unresolved)

This is surprisingly durable without forcing a complex structured editor.

### 8.3 If you want “best-in-class” later
Use an editor model that supports **stable node IDs** (structured document model). Then anchors can bind to IDs rather than raw offsets.

---

## 9. Export workflows (offline)
### 9.1 Export center
- Export Script: **PDF / DOCX / MD / TXT**
- Export Link Report (checklist): a table-style output of:
  - selection snippet
  - linked assets
  - statuses
  - missing/broken flags

### 9.2 Export behaviors
- Writes to `/exports/` with timestamped filenames
- Does not modify project state
- “Open exports folder” button

---

## 10. “Pro feel” workflows that are cheap but high impact
### 10.1 Link list panel (global)
A sortable list with filters:
- type (note/url/file/sketch)
- status (planned/used/done/broken)
- tag
- asset type (image/video/audio)

### 10.2 Keyboard-first navigation (expanded)
- `Ctrl+L` link selection
- `F2` rename/tag current asset
- `Ctrl+Shift+F` search
- `Alt+↑/↓` jump between linked selections
- `Ctrl+Enter` toggle status

### 10.3 Project portability
- “Export project as zip”
- “Open project from zip” (unzip into chosen folder)

---

## 11. MVP alignment: what to lock in early
If you lock these early, everything else becomes easy:
1. **Project folder contract** (where files live)
2. **Link object schema** (how annotations are represented)
3. **Anchor strategy** (how you find text after edits)
4. **Right panel structure** (Selection / All Links / Unresolved / Assets)

---

## 12. Suggested “Workflow acceptance tests” (quick sanity checklist)
A workflow is “robust” if these pass:

1. Create project → paste script → close app → reopen → everything is there
2. Link 10 selections → insert new paragraph at top → links still mostly resolve (or cleanly show as unresolved)
3. Move script file to another location → app can prompt to relink or reinitialize metadata
4. Export project bundle → move → open → all assets still resolve (portable)
5. Delete an asset file manually → app flags it immediately (Unresolved)
6. Export link report → shows missing/broken/planned items clearly
7. Crash mid-edit → script isn’t corrupted (safe write + backups)

---

## 13. Implementation guidance (Electron + React, offline)
This section stays strictly aligned with the provided requirements; it only translates them into implementable decisions.

### 13.1 High-level architecture
- **Electron main process**
  - File system access (project folders, assets, exports, backups)
  - OS integrations: open file in OS, reveal in folder, dialogs
  - Safe-write and backup scheduler
  - Optional zip/unzip for portability
- **Renderer (React)**
  - Two-panel UI
  - Editor view + decorations (linked selections)
  - Right panel tabs + cards
  - Search UI, link list UI, unresolved queue UI

### 13.2 Offline constraint
- No network dependency required for core functionality.
- URL links are stored as references; they do not require online resolution to be useful.

### 13.3 Script formats
Supported internally (initially):
- Load/save `script.txt` (MVP 1 requirement)
Planned:
- `script.md` / `script.fountain` (as referenced in the spec)

### 13.4 “Convert to any format when needed”
Concrete export targets already specified:
- PDF
- DOCX
- MD
- TXT
Plus: link report checklist output.

---

## 14. Data contract suggestions (optional but strongly recommended)
> The spec mentions `project.json (or project.db later)`. To keep the project portable and simple, start with JSON.

Suggested minimum fields (keep it small; expand over time):
- Project metadata (name, createdAt, updatedAt)
- Script filename + editor state
- Links list (annotations)
  - anchor fields (selectedText, offsets, prefix/suffix context, optional paragraphId)
  - linked cards (note/url/asset/sketch)
- Assets index
  - relative path, type, hash (optional), status, tags

---

## 15. Non-destructive principles (implied by the workflows)
- Opening a script file without metadata should offer **“Initialize project metadata?”** and must be **non-destructive**.
- Removing a link should **not delete the asset by default**.
- Exports should **not modify project state**.

---

## 16. Definitions (shared vocabulary)
- **Selection**: a highlighted range of text in the script editor (word/phrase/sentence/any range).
- **Annotation/Link**: a connection between a selection and one or more cards (note/url/asset/sketch).
- **Card**: UI representation of a linked item in the right panel.
- **Unresolved**: a queue of broken or incomplete items needing attention (missing files, broken anchors, etc.).
- **Status workflow**: planned → used → done (plus broken/unresolved states).

---

## 17. Scope control (how to avoid MVP bloat)
- MVP 1 focuses on **notes only** + robust project + autosave/backup.
- MVP 2 adds file assets and previews.
- MVP 3 adds sketch tool.
- MVP 4 adds repair + unresolved + search + status warnings.
- MVP 5 adds export formats + link report.

This matches the intended build sequence.

---

## Appendix A — Requirements checklist (verbatim coverage)
This is a direct checklist of the original feature statements to ensure nothing is missed.

### App idea requirements
- [ ] Should be able to edit scripts.
- [ ] Should be able to link specific sections of a script to resources that will be used in video editing.
  - [ ] Highlight sentence/phrase/word and dropdown options: link image, leave note, paste reference link.
- [ ] Script on left panel; reference material on right.
- [ ] Clicking linked selection opens associated material on right.
- [ ] App works offline.
- [ ] User can paste a new script, write/edit in app, or open existing script from a file folder.
- [ ] Edited scripts auto-saved in chosen folder; assets (images/links/videos/sketches) organized in same folder.
- [ ] Entry actions: start new script, open existing script file, import project bundle.
- [ ] Scripts can be converted to any format when needed.
- [ ] Everything managed offline.

### Other
- [ ] Electron + React

### MVP build plan (practical sequence)
- [ ] MVP 1 — Editor + projects + notes
- [ ] MVP 2 — Assets
- [ ] MVP 3 — Sketch tool
- [ ] MVP 4 — Robustness + search
- [ ] MVP 5 — Exports

### Pro features (still offline)
- [ ] Link list panel sortable by status/tag/type
- [ ] Asset reuse across selections
- [ ] Broken asset detection
- [ ] Zip/unzip project portability
- [ ] Keyboard-first linking: Ctrl+L, Ctrl+Shift+F, Ctrl+S

### Robust core workflows included
- [ ] Core objects: Project, Script document, Link/Annotation, Asset
- [ ] Project folder structure with project.json/script/assets/exports/backups
- [ ] Two-panel UI + right panel modes (Selection/All Links/Unresolved/Assets)
- [ ] Create/Open/Import project flows + robustness behaviors
- [ ] Autosave-first editor + safe write + rolling backups
- [ ] Link dialog outcomes: note/url/asset/sketch + multi-link
- [ ] Click highlight → reveal associated material + card actions
- [ ] Asset ingest + copy into project + relative paths + collision policy + optional hash dedupe
- [ ] Unresolved queue definitions + user actions
- [ ] Robust anchoring model (selectedText + offsets + prefix/suffix + optional paragraphId) + repair logic
- [ ] Export center + export behaviors
- [ ] Cheap pro-feel workflows + keyboard navigation
- [ ] MVP alignment: lock in folder contract, schema, anchor strategy, right panel structure
- [ ] Acceptance tests list (6 items)

---

*End of document.*
