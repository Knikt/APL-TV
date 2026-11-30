/* For the branch feature/guide-from-fullscreen: the TV guide over the full-screen channel (GUIDE key, ▶ in the channel list). */
module.exports = { name: "guide-from-fullscreen", run: async function (t) {
    await t.openLive();
    let s = await t.state();
    t.ok(s.osd && s.av === "PLAYING", "a channel plays full screen");

    await t.key(t.K.GUIDE, 1500);
    s = await t.state();
    t.ok(!s.osd && s.tab === "guide" && s.guide, "GUIDE opens the TV guide (tab " + s.tab + ")");
    t.ok(s.av === "PLAYING" && s.playing, "the channel goes on playing behind the guide (" + s.av + ")");
    await t.shot("guide");
    await t.key(t.K.BACK, 1200);
    s = await t.state();
    t.ok(s.osd && s.tab === "live", "Back returns to full screen over Live TV (tab " + s.tab + ", osd " + s.osd + ")");
    t.ok(s.av === "PLAYING", "the same picture is still playing (" + s.av + ")");

    await t.key(t.K.OK, 500);
    s = await t.state();
    t.ok(s.list, "OK opens the channel list");
    await t.shot("list");
    await t.key(t.K.RIGHT, 1500);
    s = await t.state();
    t.ok(!s.osd && s.tab === "guide", "▶ in the list opens the TV guide");
    await t.key(t.K.BACK, 1200);
    s = await t.state();
    t.ok(s.osd && s.tab === "live", "Back returns to full screen again");
} };
