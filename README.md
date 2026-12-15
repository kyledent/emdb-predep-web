# EMDB deposition prep (web)

**Use it online:** https://kyledent.github.io/emdb-predep-web/ (GitHub Pages, built from `main`).

A static web page for preparing EMDB/OneDep deposition metadata before you open
the OneDep pages. It runs entirely in your browser. Files you pick or drop are
read locally, and only for headers and metadata. They are never uploaded. The
one exception to "no network" is the optional NCBI Taxonomy lookup for
organisms (see below).

## What it does

- **Case-driven form.** Pick single particle (with or without a model),
  helical, subtomogram averaging or tomography. You see only the sections and
  fields that case needs, with a count of filled required fields per section.
- **Dictionary-aware inputs.** Controlled vocabularies, units and plausibility
  ranges come from the PDBx/mmCIF dictionary (v5.420). Validation includes
  ORCID checksums, the OneDep country list and the defocus range order.
- **Pre-fill from files** (drop them on the page):
  - RELION `postprocess.star`: resolution, half maps, mask, and FSC crossings
    at 0.143, ½-bit, 3σ and 0.5, shown under Resolution
  - EMDB FSC XML (also pickable under Files): the same crossings. ½-bit and 3σ
    use EMDB Validation Analysis's formulas (`js/fsc.js`, matches `emdb-predep check`)
- **Half-map FSC in the browser.** Under Files → Half maps, "Compute FSC from the
  half maps" reads both maps (and optionally a mask) from disk in a background
  worker (`js/fscworker.js`, `js/fsccompute.js`) and shows the crossings, the
  claimed-resolution check, EMDB VA's curve-shape warnings and a plot. With a
  mask it applies RELION's phase-randomisation correction (Chen et al. 2013;
  same seeded random phases and RELION's exact randomisation boundaries as the
  CLI) and checks the mask: hard or sharp edge, touching the box, density left
  outside, mask-induced correlation, a mask whose Fourier transform spreads as
  far as the band limit, and masked FSC past the band limit (mask leakage;
  the plot stops masked curves there). Low-pass filtered half maps are detected
  from the shell power (crossings stop at the filter edge), and an early dip in
  the unmasked FSC is tested for each mask by randomising only the dip shells
  (10 draws averaged, adjustable), so a mask cannot hide a real dip; masks too
  tight for that test are reported as such. When the FSC dips, it drafts text
  for the deposition's 3D reconstruction Details field, ready to edit and
  paste. Zero-mean half maps (DC removed)
  are flagged, with the RELION postprocess 999 Å trap when the leftovers have
  opposite signs, and STOPGAP's fixed output filter is named when it matches.
  A spherical mask radius search (same as `emdb-predep fsc-mask-search`) gives
  a table and plot of corrected FSCs for soft spheres of growing radius, with
  first and last 0.143 crossings and whether the curve dips and recovers. Nothing
  is uploaded. It gives the same curve as `emdb-predep check` (to 1e-6; see
  `test/fsc-halfmaps.test.mjs`, which uses small synthetic maps in
  `test/fixtures/`). Both maps are packed into one complex FFT, so memory is
  about 12 bytes per voxel: a 256³ box takes about 5 s, 300³ about 16 s, and boxes
  above 420³ are refused (use the CLI).
  - `run_data.star` (also `.gz`): voltage, Cs, particle count
  - `job.star`: symmetry
  - a previous entry's mmCIF: em_* values as weak defaults, plus software
  - map headers: box, voxel size, mode, axis order, half-map/mask grid consistency
- **Help** (top bar, and "How to use these files" in Review & export): what
  `deposition.json` and the metadata mmCIF are, and how to get them into OneDep:
  - map + model: merge the metadata into the model mmCIF and upload that;
  - map-only: upload it as the metadata file. **This is not yet confirmed on a
    OneDep site.**
  - via the API, and the fallbacks if OneDep doesn't accept the file.
  The text lives in `js/help.js`. Keep it in step with
  `emdb-predep-dev/docs/onedep-metadata-routes.md`.
- **Desktop app:** the same page runs inside `emdb-predep-desktop` (Electron).
  There, `js/desktop.js` adds a *Desktop tools* panel to Review & export,
  which can run the Python checks, save the merged model mmCIF, and deposit,
  or rehearse against the local mock. In a normal browser that module does
  nothing.
- **Organisms via NCBI Taxonomy.** The Sample section has two tabs:
  - *Source organism*, and *Expression system*, which applies only to
    recombinant or multiple-source samples.
  - Type three or more letters to search NCBI Taxonomy, then pick an
    organism. That fills the scientific name and taxonomy id, and shows the
    rank, common name and lineage.
  - Typed names are linked to an id when NCBI knows the exact name.
  - Ids are checked against NCBI: unknown ids and merged ids are flagged,
    and so is an id that belongs to a different organism, with a
    one-click fix.
  - Quick picks cover common expression systems (E. coli BL21(DE3), HEK293,
    Expi293F, Sf9, High Five, Pichia, yeast), resolved live against NCBI.
  - **This is the only feature that contacts a server.** It sends only the
    organism text or id you enter, to NCBI (`api.ncbi.nlm.nih.gov`,
    `eutils.ncbi.nlm.nih.gov`). Turn it off with *NCBI lookups* in the top bar.
- **Profiles.** Save facility, instrument, lab or person values once and apply
  them to any deposition. Export and import them as JSON to share with colleagues.
- **Provenance.** Every pre-filled field shows where its value came from.
- **Exports**
  - `deposition.json`: the [emdb-predep](https://github.com/kyledent/emdb-predep)
    spec. The CLI uses it for checks, mmCIF generation and API deposition
    (`emdb-predep metadata validate`, `metadata to-cif`, `deposit plan`).
    Put it in the folder with the data files: the spec stores file names, not paths.
  - **Metadata mmCIF**: the em_* categories with ids and links. Use it for
    map-only entries, or merge it into your model with pdb_extract or
    `emdb-predep metadata to-cif --model`.
  - **Crib sheet**: page-by-page values with copy buttons for the OneDep web
    pages. You can also print it.
- **Saving progress.**
  - The form autosaves in the browser (localStorage) as you type.
  - *Drafts → Save current draft* keeps named snapshots in the same browser.
  - *Drafts → Save draft to file* (or Ctrl/Cmd+S) writes a `.draft.json`
    (`emdb-predep-draft/1`): the whole form, with unconfirmed predictions and
    defaults, where each value came from, rejected predictions, software and
    map header facts. Import it or drop it on the form, on any computer, and it
    reopens exactly as saved. Use it for backups and to hand work to a
    colleague. Maps are not stored, only their names and header facts.
  - Opening a draft or spec file never discards the current form: if anything
    was entered, it is kept under Drafts as "… (before import …)".
  - `deposition.json` (Review & export) is different: confirmed values only,
    for the CLI and OneDep.

"Required" marks fields OneDep usually asks for. It is not an official rule set.

**Defaults come in two kinds.**

- **Case values** are exported as they are, because they follow from the case
  and change with it: reconstruction method, aggregation state, symmetry type.
- **Assumed setup values** (field emission gun, flood beam, nitrogen,
  FSC 0.143, ...) are shown with a dashed outline and a *Confirm* button. They
  are **left out of every export, and out of saved profiles, until
  confirmed**. The review dialog lists them, with a *Confirm all* button.

These assumed values are hand-picked common choices, not statistics.

**Predicted values** (subtomogram averaging only, for now) come from EMDB
statistics: 2,481 STA entries released before 2025, prepared by emdb-sta-bfactor.

- Each field is predicted from the filled field that EMDB data says is most
  informative for it (microscope → voltage, detector → energy filter). Where
  a held-out test showed it helps, a pair of filled fields is used instead.
- Confidence is the lower 95% Wilson bound of the top value's share, so a
  small sample can't look certain.
- **Each field has its own auto-fill threshold.** It is the lowest at which at
  most 2% of 2025–26 entries would have been filled wrongly. The test uses
  only filled-in fields as evidence, as the form does. Fields that never get
  there, such as resolution method and detector mode, are only ever suggested.
- *Prediction* in the top bar has three modes:
  - **auto-fill** (default) fills empty fields when the confidence reaches that field's threshold;
  - **suggest only** fills nothing; suggestions stay in the dropdowns;
  - **off** removes predictions that haven't been confirmed.
- A predicted value is marked *predicted ⓘ*; hover for the reason, e.g. "100%
  of 320 entries with this detector". Like an assumed value, it is **left out
  of the export until confirmed**.
- **Every field with known values has a dropdown.** It lists up to three
  values that EMDB entries like this one used most often (with their share),
  then OneDep's controlled list or common values, filtered as you type. The top
  suggestion is also the field's placeholder.
- **Custom values are allowed in every field.** Type a value and pick "Use …",
  or just leave the field. A value outside OneDep's controlled list gets a
  warning, not a refusal, with the closest list entries.
- Clearing a predicted value rejects it for this draft.
- Values you type, take from a file or a profile are never replaced.
- The phase plate is never predicted. It shows "usually none" instead, because
  only about 5% of entries record one. The energy filter is predicted only
  from other fields.

**EMDB-derived checks** (`js/checks.js`, the same rules as the CLI) warn about
patterns emdb-sta-bfactor found in deposited entries:
- pixel size × magnification that doesn't fit the detector;
- a whole tilt-series dose entered as the per-image dose;
- more particles used than picked;
- Falcon IV entered for what may be a Falcon 4i;
- resolution finer than Nyquist;
- a voltage unusual for the microscope;
- an unusual slit width.

These are warnings only: each also fires on some correct entries.
Drop-down lists and "did you mean" hints use OneDep's own vocabularies
(`_pdbx_item_enumeration` in the PDBx dictionary).

**Deposition sets** (`js/depset.js`): several linked EMDB entries from one study,
such as a tomogram plus subtomogram averages from CTF-corrected and from
denoised tomograms. Start one under Drafts, from the tomogram + averages
template or from the current form, or import a set file from
`emdb-predep set init`.
- A bar above the form switches between **Shared** and each entry.
  - Shared values reach every entry.
  - An entry shows inherited values as "from set: shared" or
    "from set: extends sta_ctf".
- Changing an inherited value in one entry changes only that entry. The field
  says "overrides the set" and offers "use set value".
- An entry's own value can be moved to Shared ("share with all entries").
- Never shared or inherited: files, the contour level, resolution and particle
  count.
- **Set checks & export** shows:
  - the CLI's cross-set checks, with the same rules;
  - the deposit order (what an entry links to or extends goes first);
  - each entry's related links and `extends`;
  - per-entry deposition.json and metadata mmCIF;
  - the set file for `emdb-predep set validate|expand|check`.
- Link content types are free text, as in the CLI, until OneDep's list is
  confirmed.

## Run locally

ES modules need http, so `file://` won't work:

```
python -m http.server 8000
```

Then open http://localhost:8000.

## Host on GitHub Pages

Settings → Pages → Deploy from a branch → `main` / root. The `.nojekyll` file
makes Pages serve the files as they are.

**Stamp the links before committing** a change to `css/`, `js/` or `data/`:

```
node scripts/stamp.mjs
```

Pages lets browsers cache files for about 10 minutes. Without a stamp, a
browser could combine new files with cached old ones, and the modules would fail
to load. The script hashes `css/`, `js/` and `data/` and puts that version on
every link: the stylesheet and scripts in `index.html`, each relative import in
`js/`, and the data fetches (from `<meta name="app-version">`). A changed file
therefore gives every file a new URL, and the browser loads one consistent set.
`node --test test/` fails while the stamp is out of date.

If a browser still starts with mixed files (for example, a cached old
`index.html`), `js/boot.js` refreshes `index.html` past the cache and reloads
once. If that also fails, it shows a banner asking for a hard reload.

## Data files

`data/` is generated from the Python package so that the CLI and the app share
one set of definitions. Do not edit it by hand. Edit
`emdb_predep/metadata/sections.json` or `links.json` in emdb-predep, then run:

```
python scripts/build_web_data.py ../emdb-predep-web/data
```

| File | Content |
|---|---|
| `sections.json` | cases, sections, fields, defaults, plausibility ranges |
| `links.json` | mmCIF id/link rules for the em_* categories |
| `items.json` | dictionary facts (type, units, enums) for the fields used |
| `countries.json` | OneDep's country list (from `onedep_lib`) |
| `predict_sta.json` | prediction tables (emdb-predep `scripts/build_predict_data.py`) |
| `quality_checks.json` | thresholds for the EMDB-derived checks |

## Tests

```
node scripts/stamp.mjs --check   # also part of the tests
node --test test/
```

## Layout

```
index.html, css/style.css
js/app.js       UI: form, profiles, drafts, review/export
js/model.js     state <-> deposition spec
js/validate.js  field checks (same ranges as the CLI)
js/harvest.js   STAR / mmCIF / MRC-header readers
js/export.js    mmCIF writer, profile import/export
js/taxonomy.js  NCBI Taxonomy suggest / details (cached, rate-limited)
js/predict.js   predictive fill (modes, confidence, provenance)
js/checks.js    EMDB-derived cross-field checks
js/depset.js    deposition sets: set file resolve/checks (as the CLI), shared/entry layering in the form
js/boot.js      plain script: reload once if the modules failed to load
scripts/stamp.mjs  version stamp on every link (run before committing)
test/           node --test
```
