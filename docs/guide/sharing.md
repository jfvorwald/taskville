# Keeping the sharing on

`taskville watch on` shares until you close its terminal. Add `--keep` to turn it on once per computer:

```sh
taskville watch on --relay <address of your relay> --keep
```

What is sent is the same. See [Privacy](privacy.md).

The address has to begin with `https://`. A relay on your own computer works only without `--keep`.

## Before it writes

It shows the whole of each file it will write and each command it will run. Then it asks. Without your yes it writes none of them. To show what would be sent it makes one file in your Taskville home, if it is not there yet: a random secret that hides project IDs. That file stays and is never sent.

On Linux it writes a systemd user service. On macOS it writes a launch agent. Both belong to your account. No root is needed. Neither file holds your key.

The macOS part has not been run on a Mac yet. In WSL2, systemd has to be turned on. `--keep` is not ready on Windows itself yet.

## Folders must be yours alone

The service runs while nobody watches. So no other account may be able to change Node, Taskville or the service's own folders. `--keep` refuses when another account can write to them. It prints the `chmod` command for the first one it finds. Run it and try again.

Your own group does not count as another account when nobody else is in it. That is the normal case on Ubuntu, so a fresh checkout works as it is. A shared group, such as `staff` on a Mac, is refused. So is any group on a computer that also takes its accounts from a network directory. So is a file or folder with an access list that may let another account write to it. `setfacl -b <path>` takes the list away.

## After a restart

Sharing comes back when you log in. It waits for the engine and never starts one. So run `taskville start` as usual.

On Linux, a computer that nobody logs in to needs lingering. `loginctl enable-linger` starts all your user services at boot and keeps them running after you log out. Taskville does not run it for you.

On WSL2, sharing comes back when WSL starts. Windows does not start WSL by itself.

## See it and end it

```sh
taskville watch status
taskville watch off
```

`status` says whether sharing is on and whether it comes back, and names the file it comes back from. `off` ends it and removes that file. If something could not be removed, it prints the command that removes it.

`off` removes a service file only when it is exactly what `--keep` wrote for this home. It leaves any other file, and prints the commands that remove it. This happens when you changed the file, or moved or deleted the Taskville home.

`--keep` works only where nothing is kept yet. To keep it again, for another relay or after a change, run `taskville watch off` first. If a service file is left over, `--keep` refuses and prints the commands that remove it.

## When it will not come back

`status` says why. The usual reason is that Node or Taskville moved, for example after an update. Run `taskville watch off`, then `taskville watch on --relay <address of your relay> --keep` again.

An update can leave the old Node or Taskville in place. Sharing then comes back with the old one, and `status` says so.

A refused key ends it for good. Run `taskville watch off`. Make a new key at the relay, remove the old `watch-key` file from your Taskville home and turn it on again with `--keep`.

On Linux, `journalctl --user -u <name of the service>` shows what the service said.
