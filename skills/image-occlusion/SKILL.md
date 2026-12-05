---
name: image-occlusion
description: "Turn a labelled diagram into one native Anki Image Occlusion note, a card per tested label, with the unwanted labels painted out. Use whenever the user shares a labelled image (anatomy, a map, apparatus) and asks to occlude it, card it or learn its labels."
---

# Image occlusion from a labelled diagram

Use it when the user shares a labelled diagram and wants the labels learnt in place (anatomy,
maps, apparatus): one native Image Occlusion note, one card per tested label. It needs the image
occlusion tools (the Node server has them) and Anki 23.10 or later; without them, say so rather
than writing the Occlusion field by hand.

1. **Choose.** Sort every label into tested (worth a card at the level the user asked for),
   removed (painted out, so it neither leaks an answer nor clutters) and kept (shown as context,
   such as a title or a landmark). Labels that only make sense together share a `group`, one card.
2. **Place.** Call `preview_image_occlusion` with an empty `tested` list to read the image's pixel
   size. Then place boxes by eye in those pixels, `[x0, y0, x1, y1]`, each covering the whole
   label text and nothing of its neighbours; `pad` adds a margin.
3. **Check.** Preview again and look: every tested label fully inside its numbered box, no box
   clipping another label, every removed label gone. Adjust and preview until it is right.
4. **Approval.** Show the user the preview with the card list and wait for their approval.
5. **Add** with `add_image_occlusion`, with the same boxes. It reports the note id and the card
   count; a count that differs from the number of cards in the preview means something is wrong.

Keep hide-all-guess-one on (the default): the other masks stay covered on each question, so a
neighbouring label cannot give the answer away. Turn it off only when the user wants the other
labels visible as cues.
