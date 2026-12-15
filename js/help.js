// Help: what the exported files are and how to get them into OneDep.
// Keep the claims here in step with emdb-predep-dev/docs/onedep-metadata-routes.md:
// say "verified" only for what has been tried on a OneDep site.

const ONEDEP = "https://deposit.wwpdb.org/deposition";
const PDB_EXTRACT = "https://pdb-extract.wwpdb.org/";

export function helpContent(h) {
  const a = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
  const code = (t) => h("code", {}, t);
  const pre = (t) => h("pre", { class: "cmd" }, t);
  const step = (...c) => h("li", {}, ...c);

  return [
    h("p", { class: "msg warning" },
      "Status: the metadata mmCIF is written to the PDBx/mmCIF dictionary and checked against it. ",
      "It has not yet been uploaded to a OneDep site, so which pages it fills in is not yet confirmed. ",
      "Always check every OneDep page; OneDep is the authority."),

    h("h4", { id: "help-files" }, "The two files"),
    h("ul", {},
      step(h("strong", {}, "deposition.json"), ": everything you entered, including file names and contour levels. ",
        "It is for the emdb-predep command-line tool and can be re-imported here (Import…). OneDep does not read it."),
      step(h("strong", {}, "…_metadata.cif"), ": the experimental metadata as PDBx/mmCIF ",
        code("em_*"), " categories (sample, specimen, imaging, image recording, processing, software, symmetry), ",
        "with the ids and links between them. It has no coordinates. ",
        "It does not include authors, citation, funding, molecule sequences or release instructions; ",
        "OneDep asks for those on its own pages. Assumed defaults you have not confirmed are left out.")),

    h("h4", { id: "help-model" }, "Map + model entries: merge into the model file (best-supported route)"),
    h("p", {}, "OneDep reads metadata from the model mmCIF you upload and uses it to pre-fill its pages. ",
      "This is the same route pdb_extract, Phenix and CCP4 use."),
    h("ol", {},
      step("Merge the metadata into your model, with the emdb-predep CLI:",
        pre("emdb-predep metadata validate deposition.json\nemdb-predep metadata to-cif deposition.json --model model.cif -o model_with_metadata.cif"),
        "or upload the model and the metadata to ", a(PDB_EXTRACT, "pdb_extract"), " and use its output."),
      step("In ", a(ONEDEP, "OneDep"), ", on the File upload page, upload ", code("model_with_metadata.cif"),
        " as the coordinate file (mmCIF), with your maps."),
      step("Go through every page. Fill in what is empty and correct anything OneDep read differently.")),

    h("h4", { id: "help-maponly" }, "Map-only entries: upload as a metadata file (not yet confirmed)"),
    h("p", {}, "For map-only depositions, pdb_extract produces a ", h("em", {}, "map-only-metadata"),
      " mmCIF that you upload to OneDep, and some pages are then filled in automatically. ",
      "The exported file is the same kind of file: em_* categories, dictionary-valid. ",
      "Whether OneDep accepts ours in place of pdb_extract's has not been tested yet."),
    h("ol", {},
      step("Check it first: ", code("emdb-predep metadata validate deposition.json"), "."),
      step("In OneDep, on the File upload page, upload the ", code("_metadata.cif"),
        " where OneDep offers a metadata (mmCIF) file for map-only entries."),
      step("If OneDep rejects it or fills nothing in, fall back to either: (a) ", a(PDB_EXTRACT, "pdb_extract"),
        "'s map-only route, copying values from the crib sheet into its template, or (b) the crib sheet alone, ",
        "copying each value into the OneDep pages (the copy buttons help)."),
      step("Either way, go through every page before you submit.")),

    h("h4", { id: "help-api" }, "Depositing through the API (emdb-predep CLI)"),
    h("p", {}, "The OneDep Deposition API (", code("emdb-predep deposit submit"), ") uploads files, the experiment type, ",
      "and voxel size and contour level per map. It has no separate channel for metadata: for map + model entries, ",
      "submit the merged model file from above as the model. You then finish in the OneDep pages from the link it prints."),
    pre("emdb-predep deposit plan deposition.yaml          # all checks, contacts nothing\nemdb-predep deposit submit deposition.yaml --yes   # uploads to OneDep (production by default)"),
    h("p", {}, "To rehearse without contacting wwPDB, run the local mock: ", code("emdb-predep mock-onedep"),
      " (see the emdb-predep README, \"Rehearsing against a local mock\")."),

    h("h4", { id: "help-predict" }, "Predicted values"),
    h("p", {}, "For subtomogram averaging, the form predicts values from EMDB entries like yours (for example microscope → voltage). ",
      "Predicted values are marked \"predicted\": hover for the reason, then Confirm, change or clear them. ",
      "Until you confirm them they are left out of the exports. Switch prediction to \"suggest only\" or \"off\" in the top bar."),
    h("p", {}, "Each field's dropdown (click the field or ▾) lists the most common values among EMDB entries like yours first, ",
      "with how often each was used, then OneDep's controlled list. Type to filter. ",
      "If your value isn't listed, type it and choose \"Use …\": custom values are allowed. A value outside OneDep's list gets a warning, ",
      "because the wwPDB annotators will check it."),

    h("h4", { id: "help-fsc" }, "FSC thresholds"),
    h("p", {}, "When you drop a RELION ", code("postprocess.star"), " or an EMDB FSC XML file (or pick one under Files), the form reads its FSC curve ",
      "and shows, under Resolution, where it crosses 0.143, ½-bit, 3σ and 0.5. RELION's masked, corrected curve is used. ",
      "The ½-bit and 3σ curves use the same formulas as EMDB's Validation Analysis, so they match the VA page for your entry. ",
      "This is computed in your browser; the curve is not uploaded."),
    h("p", {}, "You can also compute the FSC from the half maps themselves: pick both under Files → Half maps (and a mask, for a masked curve), ",
      "then press \"Compute FSC from the half maps\". The maps are read from disk and transformed in a background worker in this browser; nothing is uploaded. ",
      "The result is the same as ", code("emdb-predep check"), ": the crossings, a comparison with your claimed resolution, and EMDB VA's curve-shape checks ",
      "(dips below −0.1, a rise at Nyquist, bumps, cliffs), which use the unmasked curve. A 256³ box takes a few seconds; ",
      "boxes above about 420³ need more memory than a browser reliably gets, so use the CLI or the desktop app for those. "),
    h("p", {}, "With a mask, the masked FSC is corrected the way RELION's postprocess does it (phase randomisation, Chen et al. 2013): ",
      "the phases of both half maps are randomised from the resolution where the unmasked FSC drops below 0.8 (with RELION's exact boundaries), the mask is applied to these ",
      "randomised maps, and their FSC, which can only come from the mask, is subtracted. The headline numbers and the claimed-resolution check use ",
      "this corrected curve; the plot also shows the uncorrected and randomised curves. It takes about 2.5 times as long. ",
      "The mask is checked as well: a binary or sharp edge (soften it to 5–10 Å), a mask that touches the edge of the box, strong density left ",
      "outside the mask (too tight), and correlation the mask itself creates. EMDB's Validation Analysis computes only the unmasked FSC, ",
      "so its page may show a lower resolution than your masked curve. "),
    h("p", {}, "Two cases a mask can mislead: if the half maps were low-pass filtered (the form sees the shell power collapse), FSC values beyond the filter ",
      "are round-off, so crossings stop at the filter edge, and a masked curve that only crosses 0.143 there reflects the filter, not the resolution. ",
      "Past that edge the half maps carry nothing, so any masked FSC there is signal leaked through the mask from lower shells: the plot stops masked curves at the edge, and the form warns when the masked FSC past it is still high, and when the mask's own Fourier transform spreads as far as the edge (hard or small masks). ",
      "If the unmasked FSC dips below 0.143 early and recovers, a mask can make the dip vanish by leaking signal in from stronger shells; for each mask the ",
      "form therefore also randomises only the dip shells (averaging 10 independent draws by default; fewer is quicker but noisier on small boxes) and subtracts what still correlates there. ",
      "It warns when the dip was only hidden, and calls the dip untestable when the mask is so tight that those shells still correlate after randomising them. ",
      "When the FSC dips, the form also drafts text for the deposition's 3D reconstruction Details field (public in the entry), since the validation report's FSC cannot be annotated: fill in the cause and edit it before pasting. ",
      "Deposit unfiltered, unmasked half maps; EMDB's Validation Analysis reports the first unmasked crossing. ",
      "STOPGAP always low-pass filters its half maps (at box/2 − 4 Fourier pixels) and removes their mean; the form says so when the maps match. ",
      "Zero-mean halves whose leftover means have opposite signs make RELION's postprocess, run without a mask, write an all-zero map and report 999 Å: ",
      "use a mask with --force_mask."),
    h("p", {}, "Under the half maps, \"Spherical mask radius search\" repeats the corrected masked FSC with soft spheres of growing radius ",
      "(centred on the box or on the density, with an edge you choose), without needing a mask file. The table gives, for each radius, the first ",
      "0.143 crossing (what EMDB's Validation Analysis reports, for the unmasked curve), the last one (where the FSC finally stays below 0.143), ",
      "whether the curve dips and recovers, and the mask warnings. It shows how much your resolution depends on masking, and which masks remove ",
      "an early dip without cutting into the density. Same as ", code("emdb-predep fsc-mask-search"), ". ",
      "The result is saved with the draft, but not the maps: pick them again to recompute."),

    h("h4", { id: "help-save" }, "Saving partial progress"),
    h("p", {}, "The form saves itself in this browser as you go. Drafts → Save current draft keeps named copies here. ",
      "To keep a backup, move to another computer or hand the work to a colleague, use Drafts → Save draft to file (Ctrl/Cmd+S). ",
      "The .draft.json reopens exactly as saved, unconfirmed values included: drop it on the form or use Import…. ",
      "Maps are not stored in it; pick them again to re-check them. Opening a file keeps the form it replaces under Drafts."),

    h("h4", { id: "help-sets" }, "Several linked entries (deposition sets)"),
    h("p", {}, "A tomogram and the subtomogram averages made from it, or averages from CTF-corrected and from denoised tomograms, ",
      "are separate EMDB entries that share most of their metadata. Drafts → New set starts a set from a template or from this form. ",
      "Enter shared values once under Shared; each entry adds its own maps, title, resolution and anything that differs. ",
      "Set checks & export gives the deposit order, the related-entry links, each entry's files, and the set file for the CLI. ",
      "Each entry is still deposited on its own in OneDep: deposit in the order shown and cite earlier EMD ids on the Related entries page."),

    h("h4", { id: "help-privacy" }, "What leaves your computer"),
    h("p", {}, "Nothing, until you upload to OneDep yourself. This page reads files locally; drafts are stored in this browser. ",
      "The only network calls are optional NCBI Taxonomy lookups of organism names or ids (switch: NCBI lookups)."),
  ];
}
