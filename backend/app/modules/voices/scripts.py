"""Generate a short script with enough variation to distinguish recordings.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
"""

import re
from random import Random

# Keep each slot to one spoken word. Nouns used in lists are plural, and each
# pool fits every frame that uses it. Avoid homophones and alternate spellings.
POOLS = {
    "color": (
        "yellow orange purple pink brown black silver golden teal white violet olive coral "
        "copper bronze navy cream beige maroon indigo scarlet turquoise lavender charcoal"
    ).split(),
    "clothes": (
        "shirts shorts dresses jackets sweaters coats socks boots sneakers hats caps cardigans "
        "gloves mittens vests suits skirts tights leggings aprons hoodies sandals slippers blouses"
    ).split(),
    "object": (
        "chairs tables blankets cushions baskets towels buckets ladders lanterns bottles jars "
        "bowls trays plates rugs mats brushes sponges bins boxes bags crates"
    ).split(),
    "place": (
        "park garden mountain forest trail river lake pond hill field meadow valley woods ravine "
        "island village prairie bridge farm orchard plaza square stadium"
    ).split(),
    "setting": (
        "quiet crowded distant shady pleasant overgrown muddy familiar busy beautiful peaceful "
        "popular remote empty windy open pretty sheltered foggy hidden bright lively"
    ).split(),
    "produce": (
        "apples peaches bananas cherries oranges grapes melons lemons limes papayas apricots "
        "figs radishes turnips parsnips peppers onions tangerines nectarines "
        "kiwis carrots tomatoes cucumbers pumpkins"
    ).split(),
    "food_quality": (
        "fresh ripe firm lovely small large tiny huge local organic nice juicy tasty delicious "
        "popular excellent sliced chilled washed fragrant seasonal chopped"
    ).split(),
    "animal": (
        "dogs rabbits squirrels mice cats ducks geese swans horses sheep goats donkeys chickens "
        "turkeys pigeons sparrows robins crows ravens eagles foxes cows"
    ).split(),
    "animal_quality": (
        "young small large curious hungry noisy sleepy playful lazy lively quiet friendly calm "
        "nervous alert timid gentle clever muddy healthy restless busy"
    ).split(),
    "activity": (
        "reading drawing painting knitting swimming gardening cooking baking singing dancing "
        "jogging walking stretching sculpting studying sketching carving typing cleaning "
        "sorting hiking decorating"
    ).split(),
    "feeling": (
        "happy calm relaxed hopeful rested grateful cheerful pleased eager lively thoughtful "
        "curious patient steady alert content quiet comfortable refreshed satisfied proud"
    ).split(),
    "person": (
        "parents friends cousins teachers coaches artists swimmers dancers singers musicians "
        "students painters gardeners bakers cooks nurses doctors workers volunteers farmers "
        "shoppers hikers runners cyclists"
    ).split(),
}

FRAMES = (
    "I packed {color} {clothes}, {color} {clothes}, and {color} {clothes} for the trip.",
    "Would you put {color} {object} beside the {color} {object} and {color} {object}?",
    "We visited the {setting} {place}, the {setting} {place}, and the {setting} {place}.",
    "Look at those {animal_quality} {animal} near those {animal_quality} {animal} and {animal_quality} {animal}.",
    "Do we have {food_quality} {produce}, {food_quality} {produce}, or {food_quality} {produce} for lunch?",
    "I would feel {feeling}, {feeling}, and {feeling} after {activity}, {activity}, and {activity}.",
    "Did the {person} bring {color} {object} or {color} {clothes} for the {person}?",
    "Those {animal_quality} {animal} could surprise {feeling} {person} near the {setting} {place}.",
    "The {color} {clothes} look good with your {color} {clothes} and {color} {clothes}.",
    "Our {feeling} {person} met {person} for {activity} near the {setting} {place}.",
    "I noticed {food_quality} {produce} beside {color} {object} near the {setting} {place}.",
    "What about {activity} with {feeling} {person} by the {setting} {place} after {activity}?",
    "The {animal_quality} {animal} wandered between the {setting} {place} and the {setting} {place}.",
    "The {person} left {color} {object} and {color} {clothes} behind after {activity}.",
    "I spotted {animal_quality} {animal} near the {setting} {place} and the {setting} {place}.",
    "The {person} tried {activity} and {activity} and felt {feeling}, {feeling}, and {feeling}.",
    "Help yourself to {food_quality} {produce} or {food_quality} {produce} near the {color} {object}.",
    "Have {animal_quality} {animal} noticed the {animal_quality} {animal} near the {setting} {place} yet?",
    "Our {person} prefer {activity} over {activity} when feeling {feeling}, {feeling}, or {feeling}.",
    "Join {feeling} {person} near the {setting} {place} after {activity} and {activity}.",
    "Keep the {color} {clothes} beside these {color} {object} with those {color} {clothes}.",
    "Take {food_quality} {produce} to those {feeling} {person} near the {setting} {place}.",
    "Those {animal_quality} {animal} looked {animal_quality} beside {animal_quality} {animal} near the {setting} {place}.",
    "I enjoy {activity}, {activity}, {activity}, and {activity} with the {person} and {person}.",
    "Leave the {color} {object} and take those {color} {object} and {color} {object}.",
    "Those {person} brought {food_quality} {produce} and {food_quality} {produce} to share with {person}.",
    "Try {activity} or {activity} near the {setting} {place} with those {feeling} {person}.",
    "We watched {animal_quality} {animal} and {animal_quality} {animal} from the {setting} {place}.",
    "We can get {food_quality} {produce} or {food_quality} {produce} near the {setting} {place}.",
    "I noticed {color} {object}, {color} {object}, and {color} {object} near the {place}.",
    "Some {feeling} {person} gather together for {activity}, {activity}, {activity}, and {activity}.",
    "The {animal_quality} {animal} stayed near the {animal_quality} {animal} beside the {setting} {place}.",
    "Do {color} {clothes} belong with the {color} {clothes} or the {color} {clothes}?",
    "Meeting the {person} for {activity} leaves me {feeling}, {feeling}, {feeling}, and {feeling}.",
    "I prefer {food_quality} {produce}, but {person} asked for {food_quality} {produce} and {produce}.",
    "You can grab {color} {object} and {color} {object} near the {setting} {place}.",
    "The {person} and {person} tried {activity}, {activity}, and {activity} near the {place}.",
    "From the {setting} {place} I could spot {animal_quality} {animal} and {animal_quality} {animal}.",
    "We felt {feeling} and {feeling} after {activity}, {activity}, and {activity} with {person}.",
    "Can we trade those {color} {clothes} for {color} {clothes} and {color} {clothes}?",
)

SLOT = re.compile(r"\{(\w+)\}")


def generate_script(rng: Random) -> str:
    used: set[str] = set()

    def choose(match: re.Match[str]) -> str:
        word = rng.choice([word for word in POOLS[match[1]] if word not in used])
        used.add(word)
        return word

    return " ".join(SLOT.sub(choose, frame) for frame in rng.sample(FRAMES, 3))
