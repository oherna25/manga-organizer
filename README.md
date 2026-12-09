# Manga Shelf

A 3D view of a manga collection, built with [three.js](https://threejs.org). Every volume sits on a
bookcase you can orbit around, with real cover art, and you can add or remove books from a side panel.

![The collection in single rows across six bookcases](docs/single-rows.jpg)

## What it does

- **Shows the whole collection in 3D.** Each series gets its own spine, drawn from its cover art.
- **Add and remove books.** Use `+` / `−` on a series to change its volume count, `✕` to remove the
  series, or the form at the top to add a new one. Undo reverses any change.
- **Inspects books in 3D.** Click or tap a book to pull it out and turn it to face you. Drag the
  pulled-out book to spin it 360 degrees on all three axes, or use the bar to snap to **Front**,
  **Spine**, **Back**, **Top**, or **Reset**. In free float, **Keep angle** places the book back on
  the shelf at that angle.
- **Finds a series.** Search by title or author, then click the row and the camera flies to it.
- **Works on phones.** On a narrow screen the panel is a sheet at the bottom. Tap its handle to
  open or close it. Tapping a book in free float shows buttons for **360° Angle** (with 3D rings
  and a touch angle ruler), **Stand up**, depth controls, and **Move whole series**.
- **Displays figures.** Open **Figures** to add one by name and size, then drag it to any shelf
  or onto the top of a bookcase.
  Figures stand in front of the books: a book can sit behind a figure, never in front of one.

  | Size | Height |
  | --- | --- |
  | Chibi (Nendoroid) | 10 cm |
  | 1/12 (figma) | 14.5 cm |
  | Prize / Pop Up Parade | 18 cm |
  | 1/8 scale | 21 cm |
  | 1/7 scale | 24 cm |
  | 1/6 scale | 28 cm |
  | 1/4 scale | 42 cm |

  In the packed layouts a figure stands at the front edge and the books behind it move to the
  back of the shelf, or flow around it when there is no room behind. In free float a figure moves
  front to back the same way a book does (see below); books in its way are pushed back or moved to
  another gap. A figure needs a shelf tall enough for it, so a 1/4 scale figure needs a shelf
  board moved first, or the top of a bookcase, which has 60 cm of room above it.
- **Resizes the bookcase.** Open **Bookcase size** to set the height, width, depth (in inches) and
  the number of shelves, and drag any shelf board up or down in the scene. Every layout repacks
  to fit, and Undo reverses it.
- **Repacks the shelves.** Three packed layouts show how many bookcases the collection needs, and
  free float lets you place every book by hand:

  | Layout | How books are placed |
  | --- | --- |
  | Single rows | One row of upright books per shelf |
  | Efficient | Two rows deep, the back row raised on risers so it stays visible, flat stacks on top of it unless you untick **Stack books flat on top** |
  | Dense | Two rows deep with flat stacks on top of both rows; holds the most, but hides the back row |
  | Free float | Wherever you drag them: any shelf or the top of any bookcase, any spot along it, front to back, rotated to any 3D angle |

  Free float starts from the layout you were in. A book you drop rests on the shelf or on whatever
  is under it, and books left without support fall into place. Dropped into a full row, a book
  wedges itself in and pushes its neighbours aside. If the row has no room left, it lies flat
  across the tops of the other books instead. The top of each bookcase is a surface too, spanning
  the whole width of the case. Use **Add bookcase** for more room, **Remove empty** to take out
  every bookcase with nothing in it, and **Reset places** to go back to single rows.

  A book can go anywhere in the depth of its shelf, from the front edge to the back panel. While
  dragging, move it front to back in any of three ways:

  - Scroll. Scrolling up pushes it back.
  - Press `↑` to push it back or `↓` to pull it forward.
  - Hold `Shift` and move the pointer up or down. The book stays on its shelf, and moving up by
    about one shelf's height on screen takes it from the front to the back.

  Where there is no room at the depth you ask for, the book shows at the nearest depth where it
  fits, and full spots never stop it moving further. When both rows of a shelf are full, the
  nearest fit at the back can be lying flat across the back row.

  Books can rotate 360 degrees on all three axes. Tap `R`, `T`, or `F` for a 90-degree turn, or
  hold any of them to spin smoothly. Press `Q` or `E` for 15-degree yaw turns, or press `A` (or tap
  **360° Angle** on touch) to open the 3D angle rings, center trackball, and precision angle ruler.
  Rotation stops automatically against walls, shelf boards, figures, and neighbouring books, with
  magnetic 15-degree detents (hold `Shift` or toggle **Snap** for 1-degree precision). Angled books
  hold their pose, while upright square-aligned books still tip over when unsupported. When the
  bookcase changes size, books that still fit stay where you put them and the rest move to the first
  free gap.

  To move a whole series at once, right-click one of its books and then drag any of them: the
  volumes line up in order from where you drop. **Keep a series together** does this on its own
  whenever you drop a book on another shelf, or in another bookcase, than the rest of its series.
  Volumes that do not fit on the shelf carry on into the next gaps. Double-click a fallen or
  turned book to stand it back up; if it cannot stand where it is, it goes against the nearest
  side panel or neighbour that will hold it.

  Free float has simple physics. An upright book falls over unless something holds it up: a side
  panel, a neighbour that reaches at least 30% of its height, or enough books standing together
  (about four). A book facing out needs the back panel or something behind or in front of it. A
  book with something in the way of its fall ends up leaning on that instead. Dropping a book
  within about an inch of a wall or neighbour sets it down against it. A book resting on other
  books with its middle past the edge of what holds it up slides off. The top of a bookcase has
  no side panels, so a lone upright book there falls over.

  Books move with gravity. They fall faster as they drop and bounce a little when they land, and
  a book tipping over starts slowly and then slams down. A book you are dragging floats just
  above where it would rest, so letting go drops it into place.

![The efficient layout: back row on risers with flat stacks on top](docs/efficient.jpg)

![A book pulled out to show its cover](docs/cover.jpg)

## Install

You need [Node.js](https://nodejs.org) 20.19 or newer (which includes `npm`) and
[git](https://git-scm.com).

1. Download the project:

   ```bash
   git clone https://github.com/oherna25/manga-organizer.git
   ```

2. Go into the project folder:

   ```bash
   cd manga-organizer
   ```

3. Install the dependencies:

   ```bash
   npm install
   ```

4. Start the app:

   ```bash
   npm run dev
   ```

5. Open the address it prints, normally <http://localhost:5173>, in your browser.

To stop the app, press `Ctrl+C` in the terminal.

## Controls

| Action | Mouse and keyboard | Touch |
| --- | --- | --- |
| Orbit | Drag | Drag with one finger |
| Pan | Right-drag | Drag with two fingers |
| Zoom | Scroll | Pinch |
| Inspect a book in 3D | Click the book to pull it out, drag it to spin 360°, use arrows or `Q`/`E`/`R`/`T`/`F` or `1` to `4`/`0`, or click **Front** / **Spine** / **Back** / **Top** / **Reset** / **Keep angle**; click it again or press `Esc` to put it back | Tap the book, drag it to spin 360°, or tap **Front**, **Spine**, **Back**, **Top**, **Reset**, or **Keep angle**; tap it again or tap **Done** to put it back |
| Add or remove a volume of the selected series | `+` / `−` | **−** / **+** in the sheet |
| Move a shelf | Drag the shelf board up or down (`Esc` cancels) | Drag the shelf board up or down |
| Move a figure | Drag it, also onto the top of a bookcase; in free float, scroll, hold `Shift` and move the pointer up or down, or press `↑` / `↓` while dragging to move it front to back | Drag it; in free float, tap it, then **Push back** or **Pull forward** |
| Move a book (free float) | Drag it, also into a full row or onto the top of a bookcase; drag empty space to orbit | Drag it; drag empty space to orbit |
| Push it back or pull it forward (free float) | Scroll, hold `Shift` and move the pointer up or down, or press `↑` / `↓` while dragging | Tap it, then **Push back** or **Pull forward** |
| Rotate a book 360° (free float) | Tap `R` (roll), `T` (yaw), or `F` (pitch) for 90°, hold to spin smoothly, `Q` / `E` for ±15° yaw, or press `A` for the 3D angle rings and trackball (`Shift` disables 15° snap, `0` stands up, `Esc` restores) | Tap it, then **360° Angle** to drag the 3D rings, trackball, or horizontal angle ruler (**Snap** toggles 15° detents) |
| Stand a book back up (free float) | Double-click it | Tap it, then **Stand up** |
| Pick a whole series to move together (free float) | Right-click one of its books (again, or `Esc`, lets go) | Tap one of its books, then **Move whole series** (again, or **Done**, lets go) |
| Cancel a move (free float) | `Esc` while dragging | Put a second finger down before the book moves, or press **Undo** after |

## Using your own collection

The collection starts from `src/collection.json`, a list of series:

```json
[{ "title": "one piece", "author": "Eiichiro Oda", "count": 90 }]
```

Edits you make in the app are saved in your browser, not in that file. So are free float
positions, figures and the bookcase size, which **Export** does not include. **Export** downloads the current collection as JSON, **Import** loads one, and **Reset** goes back to `src/collection.json`.

**Import a list** in the side panel adds series from your AniList or MyAnimeList manga list. For
AniList, type your username. For MyAnimeList, go to
[myanimelist.net/panel.php?go=export](https://myanimelist.net/panel.php?go=export), choose Manga,
and give the downloaded `.xml` or `.xml.gz` file to **Import MyAnimeList export**. Each series gets
the volumes you have read, or all of its volumes if it is completed and none are recorded, or one
volume otherwise. Plan to read entries and light novels are skipped. The import merges into your collection: it
never removes a series or lowers a count, importing the same list again changes nothing, and
**Undo** reverses a whole import.

To build `src/collection.json` from a spreadsheet with `title`, `author` and `number of books`
columns (needs Python 3):

```bash
python3 scripts/import-xlsx.py "/path/to/manga sheet.xlsx"
```

Then look up cover art for it:

```bash
node scripts/fetch-covers.mjs
```

That writes `src/covers.json`. If a series gets the wrong cover, or none, edit
`scripts/cover-overrides.json` and run the command again:

- `search` maps a title to a better search phrase, for nicknames such as `komi`.
- `ids` pins a title to an exact AniList manga id, or to `null` to skip it.

## Notes

- Cover art comes from [AniList](https://anilist.co) and is loaded from there when the app runs, so
  covers need an internet connection. Adding a series in the app sends its title to AniList to find
  a cover.
- Importing from AniList sends your username to AniList. A MyAnimeList import sends the MyAnimeList
  ids in your export to AniList to find authors and covers, and the export file itself stays in your
  browser. After an import, up to 20 series that still have no cover get their titles sent to
  AniList to find one, the same as adding a series.
- AniList has one cover per series, so every volume of a series shows the same cover.
- Spines are generated from the cover's colour and art. They are not scans of the printed spines.
- The bookcase starts as the Room Essentials 5 Shelf Bookcase (71.18 × 24.49 × 11.57 in) with
  evenly spaced shelves. Every bookcase shares the same shelf positions. A moved board always
  leaves at least one shelf tall enough for any book, and the packed layouts skip shelves that
  are too short for the next book. Changing the height or shelf count spaces the boards evenly
  again, as does **Even shelves**.
- Book thickness and height are generated per series, not measured, so bookcase counts are estimates.
- Figures are drawn as simple stand-ins at typical sizes for each kind, not as models of real figures.
