using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

namespace OmniBridge
{
    internal static class NativeHostLauncher
    {
        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                string exeDir = AppDomain.CurrentDomain.BaseDirectory;
                string cfgPath = Path.Combine(exeDir, "launcher-target.txt");
                if (!File.Exists(cfgPath))
                {
                    return 1;
                }

                string[] lines = File.ReadAllLines(cfgPath);
                if (lines.Length < 2)
                {
                    return 1;
                }

                string nodeExe = lines[0].Trim();
                string scriptPath = lines[1].Trim();

                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + scriptPath + "\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };

                using (Process proc = Process.Start(psi))
                {
                    if (proc == null) return 1;

                    Stream hostIn = Console.OpenStandardInput();
                    Stream hostOut = Console.OpenStandardOutput();

                    Thread inThread = new Thread(() =>
                    {
                        try
                        {
                            hostIn.CopyTo(proc.StandardInput.BaseStream);
                        }
                        catch { }
                        try
                        {
                            proc.StandardInput.Close();
                        }
                        catch { }
                        try
                        {
                            if (!proc.HasExited) proc.Kill();
                        }
                        catch { }
                    });
                    inThread.IsBackground = true;
                    inThread.Start();

                    Thread errThread = new Thread(() =>
                    {
                        try
                        {
                            Stream nullOut = Stream.Null;
                            proc.StandardError.BaseStream.CopyTo(nullOut);
                        }
                        catch { }
                    });
                    errThread.IsBackground = true;
                    errThread.Start();

                    try
                    {
                        proc.StandardOutput.BaseStream.CopyTo(hostOut);
                        hostOut.Flush();
                    }
                    catch { }

                    proc.WaitForExit(3000);
                    return proc.HasExited ? proc.ExitCode : 0;
                }
            }
            catch
            {
                return 1;
            }
        }
    }
}
