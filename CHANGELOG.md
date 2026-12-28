# What's new

What changed in each version, newest first.

## 1.0.4

Commit [391b2cd](https://github.com/gowtham5m11/watchhistorysaver/commit/391b2cd)

- Asks each time you open a site that isn't saved yet, as soon as its video player appears. Before, it waited 5 minutes and stopped asking after two answers of no.
- Added **Don't ask again** to the question, for sites you never want saved.
- Removed new episode alerts. The extension no longer contacts TVmaze or sends titles there, and details saved for alerts are deleted.
- YouTube is ignored, including YouTube videos on other sites.
- The picture on the home page is now labelled as an example.

## 1.0.3

Commit [17fd0ef](https://github.com/gowtham5m11/watchhistorysaver/commit/17fd0ef)

- The question about saving on a site now says what is kept: the title, episode, time and page link.
- The website and README explain near the top why the extension needs access to all sites, and what is tracked before and after you say yes or no.
- The extension is now free software under the GPL 3.0 license, and the license is included in the download.
- Added this list of changes. New releases show their notes from it.

## 1.0.2

Commit [5db6005](https://github.com/gowtham5m11/watchhistorysaver/commit/5db6005)

- Added the [website](https://gowtham5m11.github.io/watchhistorysaver/). The extension opens it after installing.
- Added a [feedback page](https://gowtham5m11.github.io/watchhistorysaver/feedback.html) that needs no account. You can change or delete a message for one minute before it's published.
- The home page can show how many times the extension was downloaded.
- The privacy policy covers feedback messages and the download count.

## 1.0.1

Commits [4fd215a](https://github.com/gowtham5m11/watchhistorysaver/commit/4fd215a) and [51df714](https://github.com/gowtham5m11/watchhistorysaver/commit/51df714)

- Can remember which server you used for each episode and show its name when you come back. It's off until you turn it on in Settings, under Watching.
- Server names appear in the history list and the toolbar popup.
- Show names are read correctly on more sites, including sites that use the same tab title on every page.
- Added a note about this version to the website and to the extension's update message.

## 1.0.0

Commit [2888a5f](https://github.com/gowtham5m11/watchhistorysaver/commit/2888a5f)

- The first version. Saves your season, episode and time on the sites you choose, and offers to resume when you come back.
- Suggests the next episode when the site doesn't.
- Keeps a history you can search, edit, hide and delete, with separate profiles.
- Optional alerts for new episodes.
- Pauses for an hour or until you turn it back on.
- Follows a site that changes its address.
- Can delete titles you haven't watched for 3, 6 or 12 months.
- Exports your history to a file and imports it again.
