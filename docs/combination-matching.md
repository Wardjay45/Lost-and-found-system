# Overall Combination

Smart matching opens in Overall Combination. Image matching and Text matching remain available.
Combination uses CLIP ViT-B/32 and E5-base-v2 with the initial formula:

`score = 0.60 * image_similarity + 0.40 * text_similarity`

Both reports need a usable photo and description. Incomplete reports are excluded
from combination results and remain eligible for the separate appropriate mode.
Model failures are errors, rather than single-modality fallback results. All
eligible pairs are fused before selecting five suggestions per lost report.
Existing feature caches, bounded photo reads, and compact responses are reused.
Saving and reopening a match preserves its mode, component scores, model name,
and weights. No database migration or mobile search change is needed.

## Research and validation

The 60/40 split adapts the weighting in [Sanaullah Shariff (2022), p. 13](https://norma.ncirl.ie/6292/1/zahrafathimasanaullahshariff.pdf#page=15).
The thesis evaluates product matches with image cosine similarity and normalized
Levenshtein distance. Here both CLIP and E5 use cosine similarity. The weights
are an initial choice. A similarity score does not establish ownership.

- [Dhanawardhana et al. (2025)](https://www.oajaiml.com/public/uploads/archivepdf/299052212.pdf)
  supports multimodal lost-and-found matching, using learned fusion of image,
  text, location, and time. It does not establish a fixed 70/30 rule.
- [Djimesha et al. (2026)](https://ejurnal.seminar-id.com/index.php/josh/article/view/10990)
  reports best controlled campus retrieval mAP at alpha 0.5, with proxy relevance
  groups. It does not validate the independent CLIP/E5 score blend used here.
- [Clinchant et al. (2010), section 4.1](https://ceur-ws.org/Vol-1176/CLEF2010wn-ImageCLEF-ClinchantEt2010.pdf)
  compares 70/30, 50/50, and 30/70 combinations of normalized text scores and
  visual scores after text filtering; equal weights had better MAP in that test.

Compare ratios on paired photos and descriptions with labeled item identities.
Separate physical items across validation and test sets. Select weights on
validation data and evaluate Recall@1, Recall@5, and MRR or mAP on held-out test
items, comparing the same eligible candidate pools. Report missing-photo coverage
separately. Independent image-only and text-only datasets cannot establish a
combined-ratio result. Validate score calibration because the two cosine models
can have different score distributions. Mocked tests verify behavior, not actual
retrieval quality or the optimal ratio.
