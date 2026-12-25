{
  description = "gosolid development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  # The repo pod runs `nix develop` from the devShell and gets substituters and
  # trusted keys from NIX_CONFIG, so there's no nixConfig here.
  outputs =
    { self, nixpkgs, ... }:
    let
      forAllSystems = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        # nixpkgs-unstable dropped x86_64-darwin. Intel Macs use the release
        # binaries or `go install`.
        "aarch64-darwin"
      ];
    in
    {
      # The gosolid CLI: `nix run github:LunarHUE/gosolid -- gen`. It has no cgo,
      # so it builds the same on every system. The app servers it generates code
      # for need cgo, but that's their build, not this one.
      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          # callPackage makes buildGoModule overridable. gosolid reads the
          # export data of the go on PATH and falls back to slower source
          # type-checking when that go is newer than the one gosolid was built
          # with, so a flake that pins a newer Go should build gosolid with it:
          #   gosolid.packages.${system}.gosolid.override {
          #     buildGoModule = pkgs.buildGo127Module;
          #   }
          gosolid = pkgs.callPackage (
            { lib, buildGoModule }:
            buildGoModule {
              pname = "gosolid";
              version = "0-unstable-${self.shortRev or self.dirtyShortRev or "unknown"}";
              # Named so it doesn't unpack to ./go, which is GOPATH in the build.
              src = builtins.path {
                path = ./go;
                name = "gosolid-source";
              };
              subPackages = [ "cmd/gosolid" ];
              # Changes with go.sum: set it to lib.fakeHash and build to get the new one.
              vendorHash = "sha256-lamjQ3r1ZgeueHkqgJ66Q8Pp1143Dc4iYao4DiEb17A=";
              env.CGO_ENABLED = 0;
              # This test runs `go run` on a scratch module in a loop and times out
              # in the sandbox. CI runs it.
              checkFlags = [ "-skip=^TestGenWatch$" ];
              ldflags = [
                "-s"
                "-w"
                "-X main.version=${self.shortRev or self.dirtyShortRev or "devel"}"
              ];
              meta = {
                description = "GoSolid CLI";
                homepage = "https://github.com/LunarHUE/gosolid";
                license = lib.licenses.mit;
                mainProgram = "gosolid";
              };
            }
          ) { };
        in
        {
          inherit gosolid;
          default = gosolid;
        }
      );

      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          # go builds the server module; gcc gives cgo a C toolchain. bun installs
          # and runs scripts. node runs the tools themselves (tsdown, vitest,
          # size-limit), since the packages use no bun runtime features.
          basePackages = [
            pkgs.go
            pkgs.gcc
            pkgs.golangci-lint
            pkgs.bun
            pkgs.nodejs_24
          ];
        in
        {
          default = pkgs.mkShell {
            packages = basePackages;
          };
        }
        # buildFHSEnv exists only on Linux.
        // pkgs.lib.optionalAttrs pkgs.stdenv.isLinux {
          # Opt-in FHS shell for running the browser e2e suite on Nix without pulling
          # Playwright deps into the default shell (Coder repo pods already provide
          # Playwright's system libraries). Using an FHS env lets `bunx playwright install`
          # work for any @playwright/test version without coupling to nixpkgs revisions.
          e2e =
            (pkgs.buildFHSEnv {
              name = "gosolid-e2e";
              targetPkgs =
                p:
                basePackages
                ++ (with p; [
                  # Chromium
                  alsa-lib
                  at-spi2-atk
                  at-spi2-core
                  cairo
                  cups
                  dbus
                  expat
                  fontconfig
                  freetype
                  glib
                  libdrm
                  libgbm
                  libx11
                  libxcb
                  libxcomposite
                  libxdamage
                  libxext
                  libxfixes
                  libxkbcommon
                  libxrandr
                  nspr
                  nss
                  pango
                  systemd

                  # Firefox
                  dbus-glib
                  ffmpeg
                  gdk-pixbuf
                  gtk3
                  harfbuzz
                  libxcursor
                  libxi
                  libxrender
                  libxtst

                  # WebKit
                  enchant
                  gst_all_1.gst-libav
                  gst_all_1.gst-plugins-bad
                  gst_all_1.gst-plugins-base
                  gst_all_1.gst-plugins-good
                  gst_all_1.gstreamer
                  gtk4
                  hyphen
                  icu
                  lcms2
                  libGL
                  libavif
                  libepoxy
                  libevdev
                  libevent
                  libgudev
                  libjpeg
                  libmanette
                  libnotify
                  libopus
                  libpng
                  libproxy
                  libsecret
                  libsoup_3
                  libwebp
                  libxml2
                  libxslt
                  openjpeg
                  wayland
                  woff2

                  # Fonts
                  dejavu_fonts
                  liberation_ttf
                  noto-fonts-color-emoji
                ]);
              profile = ''
                export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=true
              '';
            }).env;
        }
      );
    };
}
