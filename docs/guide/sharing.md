# Keeping the sharing on

`taskville watch on` shares until you close its terminal. Add `--keep` to turn it on once per computer:

```sh
taskville watch on --relay <address of your relay> --keep
```

What is sent is the same. See [Privacy](privacy.md).

The address has to begin with `https://`. A relay on your own computer works only without `--keep`.

## Before it writes

It shows the whole of each file it will write and each command it will run. Then it asks. Without your yes it writes nothing.

On Linux it writes a systemd user service. On macOS it writes a launch agent. Both belong to your account. No root is needed. Neither file holds your key.

The macOS part has not been run on a Mac yet. In WSL2, systemd has to be turned on.

## Folders must be yours alone

The service runs while nobody watches. So no other account may be able to change Node or Taskville. `--keep` refuses when their folders are writable by your group or by others. It prints the `chmod` command for the first one it finds. Run it and try again. On many Linux computers new folders are writable by the group, so you may need this once, and again after an update.

## After a restart

Sharing comes back when you log in. It waits for the engine and never starts one. So run `taskville start` as usual.

On Linux, a computer that nobody logs in to needs lingering. `loginctl enable-linger` starts all your user services at boot and keeps them running after you log out. Taskville does not run it for you.

On WSL2, sharing comes back when WSL starts. Windows does not start WSL by itself.

## See it and end it

```sh
taskville watch status
taskville watch off
```

`status` says whether sharing is on and whether it comes back, and names the file it comes back from. `off` ends it and removes that file. If something could not be removed, it prints the command that removes it. It leaves a file that was changed, or that belongs to another Taskville home, and says so.

To share with another relay, run `taskville watch off` first.

## When it will not come back

`status` says why. The usual reason is that Node or Taskville moved, for example after an update. Run `taskville watch off`, then `taskville watch on --relay <address of your relay> --keep` again.

An update can leave the old Node or Taskville in place. Sharing then comes back with the old one, and `status` says so.

A refused key ends it for good. Make a new key at the relay and turn it on again.

On Linux, `journalctl --user -u <name of the service>` shows what the service said.
