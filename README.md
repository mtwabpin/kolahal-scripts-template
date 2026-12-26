# Your Kolahal plugins

A repository of your own plugins for [Kolahal](https://github.com/mtwabpin/kolahal), the
touch optimized terminal style launcher for Android. Kolahal lists them in **Plugins → Get more plugins**,
beside [kolahal-scripts](https://github.com/mtwabpin/kolahal-scripts), and installs them from here.
You add and update plugins when you like: nobody else has to review or merge them.

## Set it up

1. On GitHub, press **Use this template** → **Create a new repository**. Make it public: Kolahal
   reads public repositories only.
2. In your new repository, open **Settings → Pages**, and under **Build and deployment** set
   **Source** to **GitHub Actions**.
3. Open **Actions**, choose **Plugins**, and press **Run workflow**. When it has finished, your
   list is at `https://<your user name>.github.io/<repository name>/index.json`.
4. In Kolahal, open **Plugins → Get more plugins → Sources**, tap **Add source**, and type
   `<your user name>/<repository name>`. Or type `plugin source add <your user name>/<repository name>`
   at the prompt.

Kolahal 0.5.15 or newer can add a source.

## Add your plugins

- Put each plugin in its own folder: `scripts/<name>/<name>.lua` or `scripts/<name>/<name>.js`. The
  name is the command you type to run it: up to 40 of `a-z`, `0-9`, `-` and `_`.
- Each plugin describes itself in its first lines: `@title`, `@desc`, `@author` and `@version` are
  needed. [Describing a plugin](https://mtwabpin.github.io/kolahal/scripting/overview/#describing-a-plugin)
  lists every line.
- A plugin that uses the internet may list the hosts it reaches, and name the service it talks to.
  Kolahal 0.5.36 shows the hosts and the service before you turn it on, and stops a
  request to any other host:

  ```js
  // @connects api.urbandictionary.com
  // @service Urban Dictionary
  // @terms https://urbandictionary.help/tos/
  // @content people
  ```

  `@connects`: hosts separated by spaces, with no `https://`, path or port; `*.example.com` for any
  subdomain of example.com, or `*` alone for addresses you give it, such as a feed's. `@service`: the
  service's name as people know it. `@terms`: its terms or privacy page, an `https://` address.
  `@content`: what its answers are: `ai`, `people` (written by people on the web) or `data` (the
  default). An older Kolahal ignores these lines.
- Push to `main`. The **Plugins** workflow checks every plugin (`tools/check.mjs`) and publishes
  `index.json` and the plugins on GitHub Pages. A plugin that fails a check stops the publish, and
  the workflow's log says why.
- In Kolahal, Get more plugins shows the new version as an update. It keeps the list for an hour;
  the refresh button at the top reads it again at once.

Shaders (Kolahal 0.5.17 or newer) go in `shaders/<name>/<name>.agsl`, with a full
[header](https://mtwabpin.github.io/kolahal/scripting/shaders/#the-header), and are checked and published
the same way.

Get plugins can show pictures of a plugin before it is installed (Kolahal 1.19.0 or newer). They are optional:
WebP files in `scripts/<name>/pictures/`, which Kolahal makes on the phone, or `node tools/pictures.mjs <name>`
from a computer. [Pictures of a plugin](https://mtwabpin.github.io/kolahal/scripting/pictures/) says how.

`scripts/hello` and `scripts/hello-js` are examples, so there is something to publish at first.
Delete them when you have plugins of your own.

To write a plugin, start with the [scripting guide](https://mtwabpin.github.io/kolahal/scripting/overview/)
and the [API](https://mtwabpin.github.io/kolahal/scripting/api/). The `template-…` plugins in
[kolahal-scripts](https://github.com/mtwabpin/kolahal-scripts/tree/main/plugins) are commented
starting points: a command, a timer, an event on the phone, an API key, a fetch, log lines, widgets and a page.

## A branch for a Kolahal version

Nothing changes while you use `main` alone. A branch named after a Kolahal version, such as
`0.5.17`, is published for that version too, as `…/0.5.17/index.json`: Kolahal 0.5.17 or newer reads
the list of its own version first, and `main`'s when there is none. A plugin that needs a Kolahal
that isn't released yet can wait there, checked by that branch's own `tools/check.mjs`.

## How Kolahal uses it

- Kolahal reads `index.json`, which lists every plugin with its SHA-256 checksum, and installs a
  plugin only when the downloaded file matches it.
- A plugin you install arrives as any plugin from Get more plugins does: switching it on shows what
  it asks to use, and you can switch any of it off.
- Kolahal doesn't check the plugins in this repository. Anyone who adds it as a source trusts you,
  so keep it to plugins you would run yourself.

## Keeping the checker current

`tools/check.mjs`, the rules it checks by (`tools/rules.mjs` and `tools/picture-rules.mjs`), the API's names it checks calls against
(`tools/api-names.json`), `tools/site.mjs`, `tools/pictures.mjs` and `tools/zip.mjs` are copies of kolahal-scripts' own, the files that check its
plugins and Kolahal's website's Script check. The workflow is too, with one step more: `tools/current.sh`
compares the check and the files it reads with kolahal-scripts' and writes a warning when they differ. When it does, or a
new Kolahal adds a directive or an access item, take the newer files from the `tools/` folder of
[kolahal-scripts](https://github.com/mtwabpin/kolahal-scripts): from `main` for the Kolahal that is
released, or from the branch of the version it is for, such as `0.5.17`.
