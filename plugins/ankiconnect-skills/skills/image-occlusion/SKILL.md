---
name: image-occlusion
description: "Turn a labelled diagram into one native Anki Image Occlusion note, a card per tested label, with the unwanted labels painted out. Use whenever the user shares a labelled image (anatomy, a map, apparatus) and asks to occlude it, card it or learn its labels."
---

# Image occlusion from a labelled diagram

The result is one native Image Occlusion note with one card per tested label. It needs
`preview_image_occlusion` and `add_image_occlusion` (the Node server has them) and Anki 23.10 or
later. If either is missing, tell the user what to install and stop there.

1. **Choose.** Sort every label into tested (worth a card at the level the user asked for),
   removed (painted out, so it neither leaks an answer nor clutters) and kept (shown as context,
   such as a title or a landmark). Labels that only make sense together share a `group`, one card.
   Done when every label in the image sits in exactly one of the three lists.
2. **Place.** Call `preview_image_occlusion` with an empty `tested` list to read the image's pixel
   size. Then place boxes by eye in those pixels, `[x0, y0, x1, y1]`, each covering the whole
   label text and nothing of its neighbours; `pad` adds a margin. Done when every tested
   and removed label has a box.
3. **Check.** Preview again and look. Done when every tested label sits wholly inside its numbered
   box, no box clips another label, and every removed label is gone. Otherwise adjust the boxes
   and preview again.
4. **Approval.** Show the user the preview with the card list and wait for their approval.
5. **Add** with `add_image_occlusion` and the same boxes. Done when the reported card count equals
   the number of cards in the preview. Report the note id.

Keep hide-all-guess-one on (the default): the other masks stay covered on each question, so a
neighbouring label cannot give the answer away. Turn it off only when the user wants the other
labels visible as cues.
