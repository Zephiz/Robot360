#!/usr/bin/python3
"""Runs the repository's own "Install Field on robot" on the pretend laptop and types the password when asked."""
import os
import pty
import re
import select
import sys

PASSWORD = b'robot\n'


def main():
    os.chdir('/home/laptop/Robot360')
    pid, terminal = pty.fork()
    if not pid:
        os.execvp('node', ['node', 'field/host/install/install.mjs', *sys.argv[1:]])
    seen = b''
    while True:
        try:
            select.select([terminal], [], [])
            data = os.read(terminal, 4096)
        except OSError:
            data = b''
        if not data:
            break
        sys.stdout.buffer.write(data)
        sys.stdout.flush()
        seen = (seen + data)[-300:]
        if re.search(rb'password[^\n]*: ?$', seen, re.I):
            os.write(terminal, PASSWORD)
            seen = b''
    status = os.waitpid(pid, 0)[1]
    sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)


main()
