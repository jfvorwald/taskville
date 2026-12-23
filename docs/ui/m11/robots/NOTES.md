# Robot studies at G9

[Open the 3D comparison](index.html) in a WebGL 2 browser. The HTML file works on its own, offline. Drag either robot or use the Turn slider with the arrow keys. Try Walk, pause mid-stride, then switch to With original. The project button changes both suits together. In town compares the shapes on the same street.

**[G9 character decision](https://github.com/jfvorwald/taskville/issues/566)** · Use Courier for main sessions and Pip for helpers. [See them together at 00:30](index.html?view=town&family=mixed). This choice applies across city layouts. The reference remains the Cyberpunk quarter of [the original plate](../../01-minimal-3d-city.png). The [original studies](../README.md) keep the figures used for scoring.

## Direction

- **Product**. A developer should be able to spot a waiting session from the other side of the room.
- **Character**. Light on its feet, attentive, friendly.
- **World**. A small enamel machine walking on the blue slate streets of Taskville.
- **Moments**. The eyes lead when idle. An open amber palm above the shoulder leads when interrupted.
- **Signature**. The project mark cut into the breastplate also appears on the quays of the city.

The Logbook robot in B has a torso about as wide as its head, straight arm bars, broad rectangular shins and a hand that can look like the end of a sleeve. The Miniature in A has a dense stack of edges around the suit. From above, feet and gloves merge into that outline. Covering a whole body in coral also replaces its project color.

Sketch for the fitting room

```
     Taskville       Compare / Town           Light
                Courier       Pip
             [same lens and angle]
                 name         name
             [each at street scale]
        Stand    Walk    Read    Ask    Helper
               rotate      pause
```

Use Barlow from the Logbook with tabular digits. Ink #101a31, porcelain #eff6fd, blue glass #09213a, periwinkle #a59aff for Kite Fen, mint #6addbe for Lantern Shoal, and #ffb44b for a request. Each machine stands on one shared street, with no individual card, score or decorative meters. Compare the same pose in the same light. Use a directed gesture instead of an idle wave. Put the small versions beside one another so a beautiful close-up alone cannot decide it.

This is a focused study of the bodies. The new shapes are procedural. No post-processing, imported models, external generation, Blender setup, device or app settings. The request to see alternatives authorizes this design pass. The camera remains fixed until the viewer turns the models. The town uses B's own drawing, timing, reducer and Everyday recording at 00:30. The user can inspect both silhouettes before choosing a city.

## Checks planned

Compare to the plate twice before showing the designs. For each pass inspect the two full-size figures, shadows, joints, actual street-size silhouettes and raised hands. Include the current B body as a control. At the final pass check phone (390 by 844), desktop (1440 by 900), reduced motion, keyboard, day and night, turn, walking cycle, reading and helper scale. Count the town agents against the fixture. Frame rate and power are out of scope.

## First comparison with the accepted picture

Set the approved Cyberpunk city beside the first comparison, including the Logbook control, and inspected the two new figures at street size and in the town.

1. The original has a simple hand shape. The three parallel fingers on these gloves looked like rods, and the alert could be mistaken for decoration. Close the resting hands, move the thumb inside the raised palm and give that palm an amber signal.
2. The reference has one clear line from hip to foot. The dark thighs disappear into the night street. Lighten the joints, reduce the dark interruptions at the knee and shorten Pip's stance. Let the two upper bodies lead.
3. The reference figures seem to look where they are going. The first readers stare over the book and the walk swings the arm and leg on the same side. Tip the head to the page, solve each elbow from a fixed-length upper arm and forearm, and oppose the stride.

The first recording also caught 1 px of desktop overflow, a sharp end to each cast shadow and too much white on the day shell. Reduce the light and shorten the shadow. Preserve project colors under both lights. Batch fixed street poses separately from the moving close-ups. Keep the page limited to the models and the controls that compare them.

## Second comparison with the accepted picture

Compared the same reference with the revised three figures and with Pip on the night street. Three further changes are needed on the figures.

1. The reference leaves open space around the amber request. Here the lit thumb touches the outside of Pip's earpiece at the default angle. Extend the hand to the side and reserve a gap in the silhouette at both viewing angles.
2. The reference has a single, uncluttered head surface. On Courier the crown stripe cuts into the helmet and the eyes almost touch the bottom of the visor when looking down. Remove the stripe, tuck the visor edge into the shell, and ease the downward gaze.
3. The reference's resting arms hang naturally. Here both elbows jut behind the body, and the cuffs appear hinged at a sharp angle. Give Pip proportionally shorter arms, bring the elbows in and align the wrists with the forearms. Preserve the clear space between glove and hip.

## What changed

[Compare with the original](shots/three.png) or [see the mixed town](shots/town.png). Courier's narrow visor and diagonal strap give the eye a direction to follow. Pip's taller face and round antenna keep a different outline even when both robots wear the same project color. Both have a smaller waist, hinged elbows and a planted stride. An open amber hand and a ring on the street draw attention to a request while the project colors stay visible.

In town uses the six positions in the Everyday recording at 00:30. Five sessions wear Courier suits and one helper wears Pip in the mixed view. Two have requests. The town holds still and omits the labels and the log so the bodies can be judged on their own. A Read can show a book. Other work without a dedicated pose uses the standing figure. The poses in the separate close-up view are illustrations. Nothing connects to an engine or handles a real request.

### Design guidance

- `jaq-design` kept the project colors, Barlow lettering and 44 px controls consistent with the Logbook.
- `frontend-design` put both figures on one stretch of street under the same light.
- `threejs-game-director` kept the lens fixed and paired each large figure with walking, requesting and helper poses at street size.
- `threejs-aaa-graphics-builder` shaped the tapered shells, articulated knees and elbows, planted feet and contact shadows.
- `threejs-game-ui-designer` separated pose controls from the view switch and removed the secondary strip in the short window.
- [Unslop](https://heydamir.design/unslop) by Damir Sokolovsky ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) informed the removal of the crown stripe, finger rods and full-body alert color.

### Checks

Three motion tests passed on macOS. The [offline run](shots/observations.json) used Chromium with SwiftShader on Ubuntu under WSL2. It covered 17 views at 1440 by 900, [390 by 844](shots/phone-ask.png) and [480 by 360](shots/compact.png). All fit, with no overlapping controls, targets below 44 px, browser errors or external requests. The check also exercises keyboard selection, turning, pause, reduced motion, project colors, night lighting and the six-agent cast. These are browser viewport checks. No physical phone or performance measurements were involved. The close-ups use more geometry than the original robot. The performance of a moving crowd remains untested.

From the repository root with the workspace dependencies available, the following commands check the joints, rebuild the single file, and reproduce the screenshots. The last command requires Chromium and replaces the contents of the study's shots directory for the named views.

```sh
node --test docs/ui/m11/robots/model.test.mjs
node docs/ui/m11/robots/build.mjs
node docs/ui/m11/robots/capture.mjs final
```
