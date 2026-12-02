"""Built-in prompt list. Host-supplied words are deferred to a later version.

Prompts are chosen to be drawable in five seconds by a stranger on a phone.
"""

WORDS: list[str] = """
apple banana pizza donut ice cream cake cookie carrot cheese egg
cat dog fish bird snake spider pig cow duck frog bee snail whale shark
house tree flower sun moon star cloud rain snowman rainbow mountain volcano
car bus bike boat plane rocket train truck tractor
ball kite balloon umbrella key lock clock hat shoe sock glasses crown
cup fork spoon knife bottle candle lamp chair bed door window ladder
phone computer robot guitar drum bell book pencil scissors camera
heart smile ghost skull sword shield anchor flag bridge castle tent
eye nose hand foot tooth ear
""".split()

# A few multi-word prompts to exercise the space-insensitive matcher.
WORDS += ["ice cream", "hot dog", "fire truck", "light bulb", "paper plane", "traffic light"]

# Drop the two halves of "ice cream" that the split above produced on their own.
WORDS = sorted({w for w in WORDS if w not in {"ice", "cream"}})
