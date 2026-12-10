/** Template written by `cue init`. */
export const STARTER = `# cue scenario — run with: cue run {{name}}.yml
# Reference of all steps/options: cue steps
name: {{name}}
url: http://localhost:3000          # start page (opened before recording starts)
viewport: { width: 1440, height: 900 }
# out: videos/{{name}}.webm         # default videos/<name>.webm
# speed: 1                          # 2 = twice as fast
# cursor: { style: macos, clickEffect: ripple }   # macos | pointer | dot | custom (+ src); false = none
# initScript: localStorage.setItem('cookie-consent', 'yes')   # JS run before the app (or { path: init.js })
# channel: chrome                  # use an installed browser (or executablePath: ~/path/to/chrome)
# storageState: .auth/state.json    # reuse a logged-in session
# login:                            # or log in first (not recorded)
#   url: /login
#   steps:
#     - fill: input[name=email]
#       text: demo@example.com
#     - fill: input[name=password]
#       text: secret
#     - click: button[type=submit]
#     - waitFor: "[data-testid=dashboard]"

steps:
  - caption: What this video shows, in one sentence
  - click: "[data-testid=open-settings]"
    zoom: 1.8                       # zoom into the target first (true = 1.8)
    note: Open settings             # callout bubble pointing at the target
  - type: input[name=title]
    text: Hello from cue
  - highlight: .result
    note: The result updates instantly
    hold: 2000                      # ms to stay on this step
  - screenshot: result              # PNG next to the video: videos/<name>-result.png
  # - screenshot: clean             # overlays: false = no cursor/notes/caption; or selector / fullPage: true
  #   overlays: false
  - zoomOut
  # - hover: .menu
  # - press: Enter
  # - scroll: "#footer"             # or a pixel amount, e.g. scroll: 600
  # - note: .price
  #   text: Price keeps the default colour
  #   placement: bottom             # auto | top | bottom | left | right
  # - goto: /next-page
  # - waitFor: .toast
  - caption: null                   # clear the caption
  - pause: 800
`;
