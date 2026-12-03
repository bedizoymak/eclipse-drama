import argostranslate.package as p
p.update_package_index()
a = [x for x in p.get_available_packages() if x.from_code == "en" and x.to_code == "tr"][0]
p.install_from_path(a.download())
from faster_whisper import WhisperModel
import os
WhisperModel(os.environ.get("WHISPER_MODEL", "small"), device="cpu", compute_type="int8")
print("models ready")
