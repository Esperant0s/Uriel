# Uriel on Nix

`flake.nix` builds the desktop app for Linux and macOS. It gives you:

- `packages.uriel` (also `packages.default`): the installable app
- `overlays.default`: an overlay that adds `pkgs.uriel`
- `devShells.default`: a shell for working on Uriel

The package's version is read from `package.json`.

## Install into your system config (flakes)

Add the input:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    uriel.url = "github:Esperant0s/Uriel";
  };

  outputs = { self, nixpkgs, uriel, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ({ pkgs, ... }: {
          environment.systemPackages = [ uriel.packages.x86_64-linux.default ];
        })
      ];
    };
  };
}
```

For home-manager, inside your home config:

```nix
{
  inputs.uriel.url = "github:Esperant0s/Uriel";

  outputs = { nixpkgs, home-manager, uriel, ... }: {
    homeConfigurations.you = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      modules = [
        ({ pkgs, ... }: {
          home.packages = [ uriel.packages.x86_64-linux.default ];
        })
      ];
    };
  };
}
```

## Install with the overlay

Use this when you want `pkgs.uriel` everywhere instead of writing `uriel.packages...`:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    uriel.url = "github:Esperant0s/Uriel";
  };

  outputs = { nixpkgs, uriel, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        { nixpkgs.overlays = [ uriel.overlays.default ]; }
        ({ pkgs, ... }: { environment.systemPackages = [ pkgs.uriel ]; })
      ];
    };
  };
}
```

## Install for one user, without changing your config

```bash
# install into your profile
nix profile install github:Esperant0s/Uriel

# or run it once
nix run github:Esperant0s/Uriel

# from a local checkout
nix profile install .
nix run .
```

After installing, `uriel` is on your `PATH`, and a Uriel desktop entry and icon are added.

## Development shell

```bash
git clone https://github.com/Esperant0s/Uriel
cd Uriel
nix develop          # nodejs, python3, yt-dlp, ffmpeg
npm install
npm start
```

## Notes

- The package runs nixpkgs' `electron` with the app folder and puts nixpkgs' `yt-dlp` and `ffmpeg` on `PATH`, so Uriel uses those instead of downloading its own.
- Uriel's in-app updater is meant for the installers and the portable build. With Nix, update by updating the flake input (`nix flake update uriel`) or running `nix profile upgrade`.
- `npmDepsHash` in `flake.nix` has to change whenever `package.json` or `package-lock.json` change. Build once with the old hash and copy the `got:` value from the error, or work it out with `prefetch-npm-deps package-lock.json`.
- The phone apps aren't built with Nix; see the README for building them.
