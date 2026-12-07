#!/usr/bin/env python3
"""Exercise the installed shortcut and paste path with a private GTK text field."""
import os
import sys
import gi

gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk

app = Gtk.Application(application_id="local.voicepill.Probe")
result = 1

def activate(app):
    window = Gtk.ApplicationWindow(application=app, title="Voice Pill integration probe")
    entry = Gtk.Entry()
    window.set_child(entry)
    window.present()
    entry.grab_focus()
    def check():
        global result
        if entry.get_text() == "Fixture transcript.":
            result = 0
            open(os.environ["VOICE_PILL_PASS"], "w").close()
            app.quit()
            return False
        return True
    GLib.timeout_add(100, check)
    GLib.timeout_add_seconds(18, lambda: app.quit() or False)

app.connect("activate", activate)
app.run([])
sys.exit(result)
