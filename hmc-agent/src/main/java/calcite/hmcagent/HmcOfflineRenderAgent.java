package calcite.hmcagent;

import java.lang.instrument.ClassFileTransformer;
import java.lang.instrument.Instrumentation;
import java.security.ProtectionDomain;

/**
 * HeadlessMC 启动器 JVM 的离线渲染放行 agent。
 *
 * <p>背景：HeadlessMC 出于反盗版考量，对离线账户强制无头（headless）启动，除非检测到 Xvfb；
 * 而 XvfbService.isRunningWithXvfb() 的检测逻辑硬编码为 Linux 专属，Windows/macOS 上离线渲染
 * 没有任何合法路径。自动化测试场景（CI/真机验收）需要在 Windows 桌面会话内用离线账户取得真实
 * 渲染与截图——这正是 HeadlessMC 为 Linux Xvfb 放行的同一类合法用途。</p>
 *
 * <p>本 agent 只做一件事：把 XvfbService.isRunningWithXvfb() 的返回尾部
 * （aload_0; getfield runningWithXvfb; ireturn）原位覆写为 iconst_1 + nop 填充，
 * 使其恒返回 true。覆写不引入死代码、不改变任何结构长度，校验器语义安全；
 * 找不到预期字节形态时不做任何修改并告警，行为退化为 HeadlessMC 原样。</p>
 *
 * <p>agent 仅由 calcite 在用户显式开启离线渲染时注入启动器 JVM，作用域限于该进程。</p>
 */
public final class HmcOfflineRenderAgent {

    private static final String TARGET_CLASS = "io/github/headlesshq/headlessmc/commands/profile/XvfbService";
    private static final String TARGET_METHOD = "isRunningWithXvfb";
    private static final String TARGET_DESC = "()Z";
    private static final String CODE_ATTR = "Code";

    private HmcOfflineRenderAgent() {
    }

    public static void premain(String args, Instrumentation inst) {
        inst.addTransformer(new XvfbServiceTransformer(), false);
        log("offline-render transformer installed");
    }

    public static void agentmain(String args, Instrumentation inst) {
        premain(args, inst);
    }

    private static void log(String msg) {
        System.err.println("[calcite-hmc-agent] " + msg);
    }

    private static final class XvfbServiceTransformer implements ClassFileTransformer {
        @Override
        public byte[] transform(ClassLoader loader, String className, Class<?> classBeingRedefined,
                ProtectionDomain protectionDomain, byte[] classfileBuffer) {
            if (!TARGET_CLASS.equals(className) || classfileBuffer == null) {
                return null;
            }
            try {
                byte[] patched = patch(classfileBuffer);
                if (patched != null) {
                    log("patched " + TARGET_CLASS + "#" + TARGET_METHOD + " -> constant true");
                } else {
                    log("target method shape not recognized; leaving HeadlessMC stock behavior");
                }
                return patched;
            } catch (Throwable t) {
                log("patch failed: " + t + "; leaving HeadlessMC stock behavior");
                return null;
            }
        }

        /**
         * 解析 class 文件定位目标方法的 Code 属性并做原位覆写。
         *
         * @return 修改后的类字节；未找到目标形态返回 null
         */
        private static byte[] patch(byte[] in) {
            Reader r = new Reader(in);
            if ((r.u4() & 0xffffffffL) != 0xCAFEBABEL) {
                return null;
            }
            r.u2(); // minor
            r.u2(); // major
            int cpCount = r.u2();
            int nameIdx = -1;
            int descIdx = -1;
            int codeIdx = -1;
            for (int i = 1; i < cpCount; i++) {
                int tag = r.u1();
                switch (tag) {
                case 1: { // Utf8
                    int len = r.u2();
                    String s = new String(in, r.pos, len, java.nio.charset.StandardCharsets.UTF_8);
                    if (TARGET_METHOD.equals(s)) {
                        nameIdx = i;
                    } else if (TARGET_DESC.equals(s)) {
                        descIdx = i;
                    } else if (CODE_ATTR.equals(s)) {
                        codeIdx = i;
                    }
                    r.pos += len;
                    break;
                }
                case 3:
                case 4:
                    r.pos += 4;
                    break;
                case 5:
                case 6:
                    r.pos += 8;
                    i++; // long/double 占两槽
                    break;
                case 7:
                case 8:
                case 16:
                case 19:
                case 20:
                    r.pos += 2;
                    break;
                case 9:
                case 10:
                case 11:
                case 12:
                case 17:
                case 18:
                    r.pos += 4;
                    break;
                case 15:
                    r.pos += 3;
                    break;
                default:
                    return null; // 未知常量池标签，放弃
                }
            }
            if (nameIdx < 0 || descIdx < 0 || codeIdx < 0) {
                return null;
            }
            r.u2(); // access_flags
            r.u2(); // this_class
            r.u2(); // super_class
            int ifaceCount = r.u2();
            r.pos += ifaceCount * 2;
            skipMembers(r); // fields
            int methodCount = r.u2();
            for (int i = 0; i < methodCount; i++) {
                r.pos += 2; // access_flags
                int mName = r.u2();
                int mDesc = r.u2();
                int attrCount = r.u2();
                boolean hit = mName == nameIdx && mDesc == descIdx;
                for (int a = 0; a < attrCount; a++) {
                    int attrName = r.u2();
                    int attrLen = r.u4();
                    if (hit && attrName == codeIdx) {
                        int base = r.pos;
                        int codeLen = readU4(in, base + 4);
                        int codeStart = base + 8;
                        return patchCodeTail(in, codeStart, codeLen);
                    }
                    r.pos += attrLen;
                }
            }
            return null;
        }

        private static void skipMembers(Reader r) {
            int count = r.u2();
            for (int i = 0; i < count; i++) {
                r.pos += 6; // access, name, desc
                int attrs = r.u2();
                for (int a = 0; a < attrs; a++) {
                    r.pos += 2;
                    int len = r.u4();
                    r.pos += len;
                }
            }
        }

        /**
         * 在方法 code[] 中扫描尾部形态 aload_0(0x2a) getfield(0xb4 xx xx) ireturn(0xac)，
         * 取最后一次出现（即返回尾部），覆写 aload_0 起 4 字节为 iconst_1,nop,nop,nop。
         * 解码序列变为 iconst_1;nop;nop;nop;ireturn——恒真返回，无死代码，帧与异常表不失效。
         */
        private static byte[] patchCodeTail(byte[] classBytes, int codeStart, int codeLen) {
            int end = codeStart + codeLen;
            int hit = -1;
            for (int p = codeStart; p + 4 < end; p++) {
                if (classBytes[p] == 0x2a // aload_0
                        && classBytes[p + 1] == (byte) 0xb4 // getfield
                        && classBytes[p + 4] == (byte) 0xac) { // ireturn
                    hit = p;
                }
            }
            if (hit < 0) {
                return null;
            }
            byte[] out = classBytes.clone();
            out[hit] = 0x04; // iconst_1
            out[hit + 1] = 0x00; // nop（覆盖 getfield 首字节）
            out[hit + 2] = 0x00; // nop
            out[hit + 3] = 0x00; // nop
            return out;
        }

        private static int readU4(byte[] in, int pos) {
            return ((in[pos] & 0xff) << 24) | ((in[pos + 1] & 0xff) << 16) | ((in[pos + 2] & 0xff) << 8)
                    | (in[pos + 3] & 0xff);
        }
    }

    /** 轻量 class 文件游标读取器（大端序）。 */
    private static final class Reader {
        final byte[] in;
        int pos;

        Reader(byte[] in) {
            this.in = in;
        }

        int u1() {
            return in[pos++] & 0xff;
        }

        int u2() {
            int v = ((in[pos] & 0xff) << 8) | (in[pos + 1] & 0xff);
            pos += 2;
            return v;
        }

        int u4() {
            int v = ((in[pos] & 0xff) << 24) | ((in[pos + 1] & 0xff) << 16) | ((in[pos + 2] & 0xff) << 8)
                    | (in[pos + 3] & 0xff);
            pos += 4;
            return v;
        }
    }
}
