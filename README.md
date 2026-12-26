# Watch History Saver

A browser extension that remembers which episode you reached and where you stopped in a movie or show, on the sites you choose. No account needed.

[![Download for Chrome, Brave and Arc](.github/download.svg)](https://github.com/gowtham5m11/watchhistorysaver/releases/latest/download/watch-history-saver.zip)

[Website](https://gowtham5m11.github.io/watchhistorysaver/) · [Send feedback](https://gowtham5m11.github.io/watchhistorysaver/feedback.html), no account needed · [What's new](CHANGELOG.md)

It doesn't host or provide videos. It works on pages you open yourself.

## Access and tracking

**It needs access to all sites.** Your browser describes this as permission to "read and change all your data on all websites". That is broad, so here is why it's needed and how it's used:

- **Why all sites:** it can't know in advance which sites you watch on, and it has to be on a page to notice that a video is playing. Many sites also load their player from a different address.
- **What it reads:** the page's address and title, episode details, links to the next episode, and the state of any video. It reads the site's server names only if you turn on **Remember the server I used**.
- **What it changes:** it shows its own prompts on the page. It moves or plays the video, or opens the next episode, only when you choose that in a prompt.

**It saves what you watch only after you say yes on that site.**

| On a site | What happens |
|---|---|
| **Before you answer** | It reads the page's address and title, the episode, and the video's time. It holds this temporarily, and it's gone when you close the tab or browser. |
| **You say yes** | It saves the title, season and episode, your place, when you watched, and the page's address. |
| **You say no** | Nothing is added to your history. It asks once more, then keeps only your answer so that it doesn't ask again. |

- What it saves stays in your browser, and we never receive it. The one exception is optional: new episode alerts send the titles of your series to TVmaze.
- It doesn't keep a list of the other pages you visit, or record passwords, messages or what you type.
- To stop on a site, click the extension's icon and turn off **Track this site**. You can also pause it everywhere.

## What it does

- **Saves your place:** the season, episode and exact time in a series, or the time in a movie.
- **Helps you resume:** offers **Resume from 42:10** or **Start over** when you come back.
- **Remembers the server:** optionally saves which server you used for each episode, and shows it when you return.
- **Suggests the next episode:** only when the site doesn't offer one itself.
- **Keeps a history:** search, edit, hide or delete titles, or add one yourself.
- **Separates people:** each profile on a shared browser has its own list.
- **Pauses when you want:** stop all tracking for an hour, or until you turn it back on.
- **Tells you about new episodes:** optional alerts when a series in your list airs a new one.
- **Follows a site that moves:** updates your saved links when a site changes its address.
- **Cleans up:** can delete titles you haven't watched for 3, 6 or 12 months.
- **Backs up:** export your history to a file and import it in another browser.

## How it works

1. **Start watching.** Nothing appears at first.
2. **It asks once.** After about 5 minutes of playback, it asks whether to save your place on that site.
   - **Yes** keeps what you've watched so far and saves from then on.
   - **No** means it asks once more, the first time you pause. Say no again and it won't ask on that site again.
3. **It saves as you watch.** It reads the title and episode from the page and the time from the player.
4. **Come back later.** Open the same episode or movie and choose whether to resume. It never jumps by itself.

To see your list or change your answer for a site, click the extension's icon. If a title or episode is wrong, choose **Fix details** there, and it remembers the correction.

## Install

**Chrome, Brave and Arc** (version 121 or later)

1. [Download the extension](https://github.com/gowtham5m11/watchhistorysaver/releases/latest/download/watch-history-saver.zip) and unzip it.
2. Move the folder somewhere permanent. The browser runs the extension from it.
3. Open `chrome://extensions`, `brave://extensions` or `arc://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and select the folder.

**Firefox:** not available yet.

**To update:** export your history as a backup, replace the files in the same folder with the new ones, then press reload on the extensions page.

## Privacy

- There is no account, sync, analytics or advertising.
- It doesn't run in private windows.
- If you turn on new episode alerts, the titles of your series are sent to [TVmaze](https://www.tvmaze.com/), which provides the episode data.
- Copies installed by hand check GitHub once a day for a new version. You can turn this off.
- Removing the extension deletes your history, so export it first.

Read the full [privacy policy](docs/privacy.html).

## Good to know

- Some sites don't label episodes clearly, so you may need to correct a title.
- Some players can't be tracked.
- Live streams and videos under 5 minutes are ignored. You can change the minimum in Settings.
- Profiles and hidden titles aren't password protected.

## License

Copyright (C) 2026 gowtham5m11

Watch History Saver is free software under the [GNU General Public License, version 3](LICENSE). You can use, study, change and share it. If you share it, changed or not, you must do so under the same license and make the source code available. It comes with no warranty.
