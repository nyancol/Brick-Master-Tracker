## ADDED Requirements

### Requirement: Version and Source Colophon
The footer SHALL display the running application version next to a link to the project's git repository, styled as era-default footer furniture.

#### Scenario: Version display
- **WHEN** the home page footer is rendered
- **THEN** it SHALL show the app version in `vMAJOR.MINOR.PATCH` form, frozen from `package.json` at build time via a Vite `define` constant

#### Scenario: Repository link
- **WHEN** the repository link in the colophon is followed
- **THEN** it SHALL open https://github.com/nyancol/Brick-Master-Tracker in a new browser tab with `rel="noopener"` set

#### Scenario: Colophon localization
- **WHEN** the language is en or fr
- **THEN** the colophon's link label SHALL exist in both the en and fr locale dictionaries

#### Scenario: Colophon theming
- **WHEN** the theme is Day or Dungeon
- **THEN** the version and link SHALL render legibly with the fixed era footer colors and era-default link styling
