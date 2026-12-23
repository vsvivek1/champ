package app.champ.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkTest {
    private val key = "ABCDEFGHJKLMNPQRSTUV"

    /** The two hex strings come from mobileApi.js signRequest / signReply. */
    @Test fun signsExactlyLikeTheLaptop() {
        assertEquals("54240c704a614162174d7c034e84791306db8f663e66f505c58ff032404ca27b",
            Sign.request(key, "POST", "/m/order", 1700000000000, "n-1", "{\"a\":1}"))
        assertEquals("770fab1272134f80ff9543820f30e94e0dd6c4242a65f71e9de5e8ca93fe35d5", Sign.reply(key, "n-1", "{\"price\":\"₹5\"}"))
    }

    @Test fun readsTheAddressHoweverItIsTyped() {
        fun base(a: String) = Pairing.of(a, "abcd-efgh-jklm-npqr-stuv")?.also { assertEquals(key, it.key) }?.base
        assertEquals("http://thinkpad.tail1.ts.net:3456", base("thinkpad.tail1.ts.net"))
        assertEquals("http://100.101.102.103:3457", base(" 100.101.102.103:3457/ "))
        assertEquals("https://thinkpad.tail1.ts.net", base("https://thinkpad.tail1.ts.net/"))
        assertEquals("http://thinkpad:3456", base("http://thinkpad:3456"))
        assertNull(base("ftp://thinkpad")); assertNull(base("")); assertNull(Pairing.of("thinkpad", "short"))
    }

    @Test fun readsThePairingCode() {
        assertEquals(Pairing("http://thinkpad.tail1.ts.net:3456", key), Pairing.ofCode("champ://thinkpad.tail1.ts.net:3456/$key"))
        assertEquals("https://thinkpad.tail1.ts.net", Pairing.ofCode("champ://thinkpad.tail1.ts.net:443/$key")?.base)
        assertNull(Pairing.ofCode("https://example.com/x"))
    }

    @Test fun writesMoneyTheIndianWay() {
        assertEquals("₹12,34,567", rupees(1234567)); assertEquals("−₹1,500", rupees(-1500)); assertEquals("+₹950", signedRupees(950))
    }
}
