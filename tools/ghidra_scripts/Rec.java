import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.address.*;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import java.io.*;
import java.util.*;

public class Rec extends GhidraScript {
    static PrintWriter w;
    static DecompInterface di;
    void dec(Function f) throws Exception {
        DecompileResults r = di.decompileFunction(f, 120, monitor);
        w.println("=== " + f.getEntryPoint() + " " + f.getName() + " body=" + f.getBody());
        if (r.getDecompiledFunction() != null) w.println(r.getDecompiledFunction().getC());
        else w.println("DECOMP-ERR " + r.getErrorMessage());
        w.flush();
    }
    public void run() throws Exception {
        w = new PrintWriter(new FileWriter(getScriptArgs()[0]));
        di = new DecompInterface();
        di.openProgram(currentProgram);
        String mode = getScriptArgs()[1];
        if (mode.equals("refs")) {
            Address a = toAddr(getScriptArgs()[2]);
            ReferenceIterator it = currentProgram.getReferenceManager().getReferencesTo(a);
            Set<Function> callers = new LinkedHashSet<>();
            while (it.hasNext()) {
                Reference r = it.next();
                w.println("REF " + r.getFromAddress() + " type=" + r.getReferenceType());
                Function f = getFunctionContaining(r.getFromAddress());
                if (f != null) callers.add(f);
            }
            for (Function f : callers) dec(f);
        } else if (mode.equals("funcs")) {
            Address lo = toAddr(getScriptArgs()[2]);
            Address hi = toAddr(getScriptArgs()[3]);
            for (Function f : currentProgram.getFunctionManager().getFunctions(lo, true)) {
                if (f.getEntryPoint().compareTo(hi) > 0) break;
                w.println("FN " + f.getEntryPoint() + " " + f.getName() + " size=" + f.getBody().getNumAddresses());
            }
        } else if (mode.equals("decomp")) {
            for (int i = 2; i < getScriptArgs().length; i++) {
                Address a = toAddr(getScriptArgs()[i]);
                Function f = getFunctionContaining(a);
                if (f == null) f = getFunctionAt(a);
                if (f == null) f = getFunctionContaining(a.subtract(1));
                if (f == null) { w.println("=== " + a + " NOFUNC"); continue; }
                dec(f);
            }
        } else if (mode.equals("mkdecomp")) {
            ghidra.program.model.lang.Register tmode = currentProgram.getRegister("TMode");
            for (int i = 2; i < getScriptArgs().length; i++) {
                Address a = toAddr(getScriptArgs()[i]);
                if ((a.getOffset() & 1) != 0) a = a.subtract(1);
                Function f = getFunctionAt(a);
                if (f == null) {
                    try { clearListing(a, a.add(4)); } catch (Exception e) { }
                    currentProgram.getProgramContext().setValue(tmode, a, a, java.math.BigInteger.valueOf(1));
                    disassemble(a);
                    f = createFunction(a, null);
                }
                if (f == null) { w.println("=== " + a + " MKFAIL"); continue; }
                dec(f);
            }
        } else if (mode.equals("asm")) {
            Address lo = toAddr(getScriptArgs()[2]);
            Address hi = toAddr(getScriptArgs()[3]);
            for (Instruction ins : currentProgram.getListing().getInstructions(lo, true)) {
                if (ins.getAddress().compareTo(hi) > 0) break;
                w.println(ins.getAddress() + "  " + ins.toString());
            }
        } else if (mode.equals("mmrefs")) {
            java.util.Map<String, Object[]> regs = new java.util.HashMap<>();
            Address lo = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x81001000L);
            Address hi = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x817ff000L);
            java.util.Set<Long> wanted = new java.util.HashSet<>();
            for (int i = 2; i < getScriptArgs().length; i++) wanted.add(Long.decode(getScriptArgs()[i]));
            for (Instruction ins : currentProgram.getListing().getInstructions(lo, true)) {
                if (ins.getAddress().compareTo(hi) > 0) break;
                String mn = ins.getMnemonicString().toLowerCase();
                if (!mn.equals("movw") && !mn.equals("movt")) continue;
                ghidra.program.model.lang.Register rd = ins.getRegister(0);
                if (rd == null) continue;
                Object[] objs = ins.getOpObjects(1);
                if (objs.length == 0 || !(objs[0] instanceof ghidra.program.model.scalar.Scalar)) continue;
                long imm = ((ghidra.program.model.scalar.Scalar)objs[0]).getUnsignedValue();
                if (mn.equals("movw")) {
                    regs.put(rd.getName(), new Object[]{imm, ins.getAddress()});
                } else {
                    Object[] prev = regs.get(rd.getName());
                    if (prev == null) continue;
                    if (ins.getAddress().subtract((Address)prev[1]) > 0x10) continue;
                    long val = (((Number)prev[0]).longValue() & 0xffff) | (imm << 16);
                    if (wanted.contains(val)) w.println("MMREF " + prev[1] + " -> 0x" + Long.toHexString(val));
                }
            }
        } else if (mode.equals("imm")) {
            long want = Long.decode(getScriptArgs()[2]);
            Address lo = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x81001000L);
            Address hi = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x817ff000L);
            for (Instruction ins : currentProgram.getListing().getInstructions(lo, true)) {
                if (ins.getAddress().compareTo(hi) > 0) break;
                String mn = ins.getMnemonicString().toLowerCase();
                if (!mn.startsWith("add")) continue;
                for (int oi = 0; oi < ins.getNumOperands(); oi++) {
                    Object[] objs = ins.getOpObjects(oi);
                    if (objs.length == 1 && objs[0] instanceof ghidra.program.model.scalar.Scalar
                            && ((ghidra.program.model.scalar.Scalar)objs[0]).getSignedValue() == want) {
                        Function f = getFunctionContaining(ins.getAddress());
                        w.println("IMM " + ins.getAddress() + " " + ins.toString() + " fn=" + (f == null ? "?" : f.getName()));
                    }
                }
            }
        } else if (mode.equals("scalar")) {
            long want = Long.decode(getScriptArgs()[2]);
            Address lo = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x81001000L);
            Address hi = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x817ff000L);
            for (Instruction ins : currentProgram.getListing().getInstructions(lo, true)) {
                if (ins.getAddress().compareTo(hi) > 0) break;
                for (int oi = 0; oi < ins.getNumOperands(); oi++) {
                    Object[] objs = ins.getOpObjects(oi);
                    for (Object o : objs) {
                        if (o instanceof ghidra.program.model.scalar.Scalar
                                && ((ghidra.program.model.scalar.Scalar)o).getUnsignedValue() == want) {
                            Function f = getFunctionContaining(ins.getAddress());
                            w.println("SC " + ins.getAddress() + " " + ins.toString() + " fn=" + (f == null ? "?" : f.getName()));
                        }
                    }
                }
            }
        } else if (mode.equals("off")) {
            String needle = getScriptArgs()[2].toLowerCase();
            Address lo = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x81001000L);
            Address hi = currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(0x817ff000L);
            for (Instruction ins : currentProgram.getListing().getInstructions(lo, true)) {
                if (ins.getAddress().compareTo(hi) > 0) break;
                String t = ins.toString().toLowerCase();
                if (t.contains(needle)) {
                    Function f = getFunctionContaining(ins.getAddress());
                    w.println("OFF " + ins.getAddress() + " " + ins.toString() + " fn=" + (f == null ? "?" : f.getName()));
                }
            }
        } else if (mode.equals("vtable")) {
            Address a = toAddr(getScriptArgs()[2]);
            int n = Integer.parseInt(getScriptArgs()[3]);
            for (int i = 0; i < n; i++) {
                Address slot = a.add(i * 4);
                long v = getInt(slot) & 0xffffffffL;
                Function f = null;
                Address tgt = toAddr(v & ~1L);
                if (tgt != null) {
                    f = getFunctionAt(tgt);
                    if (f == null) f = getFunctionContaining(tgt);
                }
                w.println("SLOT " + i + " @" + slot + " = 0x" + Long.toHexString(v) + " " + (f == null ? "" : f.getName()));
            }
        }
        w.close();
        di.dispose();
    }
}
