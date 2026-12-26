# Watch History Saver

A browser extension that remembers which episode you reached and where you stopped in a movie or show, on the sites you choose. No account needed.

[![Download for Chrome, Brave and Arc](.github/download.svg)](https://github.com/gowtham5m11/watchhistorysaver/releases/latest/download/watch-history-saver.zip)

[Website](https://gowtham5m11.github.io/watchhistorysaver/) · [Send feedback](https://gowtham5m11.github.io/watchhistorysaver/feedback.html), no account needed

It doesn't host or provide videos. It works on pages you open yourself.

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

- Your history stays in your browser. There is no sync, analytics or advertising.
- It needs access to all sites so that it can notice a playing video before asking about that site.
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
