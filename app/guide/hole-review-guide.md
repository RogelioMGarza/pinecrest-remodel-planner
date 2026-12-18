# Pinecrest hole review guide

Version: 3 (2026-12-18)
Applies to: one hole record selected in the Pinecrest Remodel Planner. All data is synthetic.
A field counts as missing when it is absent, null or an empty string. The value 0 is present.

## R1 - Complete for a remodel review
A hole record is complete when every field below is present:

- hole_id
- course_target_tier
- difficulty_index
- hole_tier
- green_slope_pct
- elevation_change_ft
- bunker_count
- last_renovated_year

Result: "complete" if all are present, otherwise "incomplete".
Evidence: the missing field names, or "all 8 required fields present".

## R2 - First missing required field
Check the R1 fields in the order listed above.

Result: the name of the first field that is missing, or "none" if every R1 field is present.
Evidence: that field's value in the selection (null or absent), or "none missing".

## R3 - Route the review
Status "ready" when R1 is "complete": the hole can go to the remodel review as it is.
Status "needs_info" when R1 is "incomplete": ask ONE specific question that would supply the R2 field for this hole
(name the hole and the field), for example "When was hole E06 last renovated (year)?".
Report the rule that decided the status ("R1") and a one-sentence reason that names the field or values used.
