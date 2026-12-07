import gi
gi.require_version("Gtk", "4.0")
from gi.repository import Gtk

app = Gtk.Application(application_id="local.voicepill.TryDictation")

def activate(app):
    window = Gtk.ApplicationWindow(application=app, title="Voice Pill · Dictation test")
    window.set_default_size(620, 320)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14,
                  margin_start=24, margin_end=24, margin_top=20, margin_bottom=24)
    box.append(Gtk.Label(label="Hold Home while speaking. Release to transcribe and paste.", xalign=0))
    field = Gtk.TextView(wrap_mode=Gtk.WrapMode.WORD_CHAR, left_margin=12, right_margin=12,
                         top_margin=12, bottom_margin=12)
    scroll = Gtk.ScrolledWindow(vexpand=True, has_frame=True)
    scroll.set_child(field)
    box.append(scroll)
    window.set_child(box)
    window.present()
    field.grab_focus()
    print("Dictation field opened", flush=True)

app.connect("activate", activate)
app.run([])
