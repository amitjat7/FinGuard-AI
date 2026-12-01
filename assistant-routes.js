// assistant-routes.js
// FinGuard AI - Advanced AI CFO Assistant & Audit Logs Engine

export function setupAssistantRoutes(app, supabaseAdmin, authenticateUser) {
  
  // Advanced AI CFO Chatbot Route
  app.post('/api/assistant/query', authenticateUser, async (req, res) => {
    try {
      const { query } = req.body;
      const userId = req.user.id;
      if (!query) return res.status(400).json({ error: 'Query required' });

      // Fetch user's subscriptions
      const { data: subs } = await supabaseAdmin
        .from('subscriptions')
        .select('*')
        .eq('user_id', userId);

      const list = subs || [];
      const q = query.toLowerCase();

      if (list.length === 0) {
        return res.json({ reply: "Aapke account mein abhi koi subscription add nahi hai. Pehle kuch bills upload karein, fir main aapko analysis de sakta hoon." });
      }
      // --- 0. AUTO HEALTH CHECK (Naya Feature) ---
      if (q.includes('health') || q.includes('check') || q.includes('summary report')) {
        let totalInr = 0;
          list.forEach(s => {
              let monthly = parseFloat(s.amount) || 0;
                  if (s.billing_cycle === 'yearly') monthly /= 12;
                      if (s.billing_cycle === 'quarterly') monthly /= 3;
                          totalInr += monthly;
                            });

                              const missingGstin = list.filter(s => !s.vendor_gstin || s.vendor_gstin.trim() === '');
                                const itcLoss = missingGstin.reduce((a, s) => a + (parseFloat(s.amount) || 0) * 0.18, 0);
                                  
                                    const idle = list.filter(s => s.seats > 1 && s.active_seats < s.seats);
                                      const vendorMap = {};
                                        list.forEach(s => { const k = (s.vendor_name || '').toLowerCase().trim(); vendorMap[k] = (vendorMap[k] || 0) + 1; });
                                          const dups = Object.entries(vendorMap).filter(([_, count]) => count > 1);

                                            let report = `🏥 **Financial Health Report:**\n\n`;
                                              report += `💰 **Total Spend:** ₹${Math.round(totalInr).toLocaleString()} / month\n`;
                                                report += `📦 **Active Subs:** ${list.length}\n\n`;
                                                  
                                                    if (dups.length > 0) report += `⚠️ **Duplicates:** ${dups.length} vendors ka bill double hai.\n`;
                                                      if (missingGstin.length > 0) report += `🧾 **GST Loss:** ₹${Math.round(itcLoss).toLocaleString()} ka ITC loss ho raha hai.\n`;
                                                        if (idle.length > 0) report += `🪑 **Idle Seats:** ${idle.length} vendors mein seats waste ho rahi hain.\n`;
                                                          
                                                            if (dups.length === 0 && missingGstin.length === 0 && idle.length === 0) {
                                                                report += `✅ Aapka account ekdum healthy hai! Koi major risk nahi mila.`;
                                                                  } else {
                                                                      report += `\n\n👉 *Suggestion: Kripya in risks ko theek karein taaki paise bach sakein.*`;
                                                                        }
                                                                          
                                                                            return res.json({ reply: report });
                                                                            }

      // --- 1. TOTAL SPEND / SUMMARY ---
      if (q.includes('total') || q.includes('kharcha') || q.includes('expense') || q.includes('summary') || q.includes('report')) {
        let totalInr = 0;
        list.forEach(s => {
          let monthly = parseFloat(s.amount) || 0;
          if (s.billing_cycle === 'yearly') monthly /= 12;
          if (s.billing_cycle === 'quarterly') monthly /= 3;
          totalInr += monthly;
        });
        return res.json({ reply: `📊 **Financial Summary:** Aapka current total monthly expense ₹${Math.round(totalInr).toLocaleString()} hai. Aapke paas total ${list.length} active subscriptions hain.` });
      }

      // --- 2. HIGHEST COST VENDOR ---
      if (q.includes('mehnga') || q.includes('expensive') || q.includes('highest') || q.includes('max') || q.includes('sabse zyada')) {
        const highest = list.reduce((prev, current) => (parseFloat(prev.amount) > parseFloat(current.amount)) ? prev : current);
        return res.json({ reply: `💰 Aapka sabse mehnga subscription **${highest.vendor_name}** hai, jiska amount ${highest.currency} ${highest.amount} hai. Iska renewal ${highest.renewal_date} ko hai.` });
      }

      // --- 3. SPECIFIC VENDOR QUERY (e.g., "AWS ka kitna bill hai?") ---
      const vendorNames = list.map(s => s.vendor_name.toLowerCase());
      const matchedVendorName = vendorNames.find(v => q.includes(v.split(' ')[0])); 
      
      if (matchedVendorName && !q.includes('total')) {
        const vSub = list.find(s => s.vendor_name.toLowerCase().includes(matchedVendorName));
        return res.json({ reply: `🔍 **${vSub.vendor_name}** ka subscription: Amount ${vSub.currency} ${vSub.amount} hai, aur ye ${vSub.renewal_date} ko renew hoga. Status: ${vSub.status.toUpperCase()}` });
      }

      // --- 4. DEPARTMENT SPEND (Organization Mode) ---
      if (q.includes('department') || q.includes('team') || q.includes('vibhag')) {
        const deptMap = {};
        list.forEach(s => {
          const dept = s.department || 'General';
          const amt = parseFloat(s.amount) || 0;
          deptMap[dept] = (deptMap[dept] || 0) + amt;
        });
        
        let maxDept = 'None';
        let maxAmt = 0;
        for (const [dept, amt] of Object.entries(deptMap)) {
          if (amt > maxAmt) { maxAmt = amt; maxDept = dept; }
        }
        return res.json({ reply: `🏢 Sabse zyada kharcha **${maxDept}** department ka hai, jiska total ₹${Math.round(maxAmt).toLocaleString()} hai.` });
      }

      // --- 5. DUPLICATES ---
      if (q.includes('duplicate') || q.includes('repeat')) {
        const vendorMap = {};
        list.forEach(s => {
          const k = (s.vendor_name || '').toLowerCase().trim();
          vendorMap[k] = (vendorMap[k] || 0) + 1;
        });
        const dups = Object.entries(vendorMap).filter(([_, count]) => count > 1);
        if (dups.length > 0) {
          const names = dups.map(d => d[0]).join(', ');
          return res.json({ reply: `⚠️ Haan, mujhe ${dups.length} duplicate subscriptions mile hain (${names}). Inhe delete karke aap extra paise bacha sakte hain.` });
        }
        return res.json({ reply: "✅ Achhi khabar hai! Abhi koi duplicate subscription nahi mila." });
      }

      // --- 6. GST ITC LOSS ---
      if (q.includes('gst') || q.includes('tax') || q.includes('itc')) {
        const missingGstin = list.filter(s => !s.vendor_gstin || s.vendor_gstin.trim() === '');
        const itcLoss = missingGstin.reduce((a, s) => a + (parseFloat(s.amount) || 0) * 0.18, 0);
        if (missingGstin.length > 0) {
          return res.json({ reply: `🧾 Aapke ${missingGstin.length} vendors ke paas GSTIN nahi hai. Is wajah se aapko har mahine approx ₹${Math.round(itcLoss).toLocaleString()} ka Input Tax Credit (ITC) loss ho raha hai.` });
        }
        return res.json({ reply: "✅ Sabhi vendors ke paas GSTIN hai. Aapko koi GST ITC loss nahi ho raha." });
      }

      // --- 7. UPCOMING RENEWALS ---
      if (q.includes('renew') || q.includes('upcoming') || q.includes('due') || q.includes('aane wala')) {
        const today = new Date();
        const nextWeek = new Date();
        nextWeek.setDate(today.getDate() + 7);
        const upcoming = list.filter(s => {
          const d = new Date(s.renewal_date);
          return d >= today && d <= nextWeek;
        });
        if (upcoming.length > 0) {
          const details = upcoming.map(u => `${u.vendor_name} (${u.renewal_date})`).join(', ');
          return res.json({ reply: `📅 Agle 7 din mein aapke ${upcoming.length} subscriptions renew hone wale hain: ${details}.` });
        }
        return res.json({ reply: "✅ Agle 7 din mein koi renewal nahi hai." });
      }

      // --- 8. IDLE SEATS / WASTE ---
      if (q.includes('seat') || q.includes('idle') || q.includes('waste') || q.includes('wasted')) {
        const idle = list.filter(s => s.seats > 1 && s.active_seats < s.seats);
        const totalWaste = idle.reduce((a, s) => a + ((s.amount / s.seats) * (s.seats - s.active_seats)), 0);
        if (idle.length > 0) {
          return res.json({ reply: `🪑 Aapke paas ${idle.length} vendors mein idle (unused) seats hain. Inko cancel karke aap monthly approx ₹${Math.round(totalWaste).toLocaleString()} bacha sakte hain.` });
        }
        return res.json({ reply: "✅ Aapki saari seats active hain. Koi seat waste nahi ho raha." });
      }

      // --- 9. PRICE HIKES ---
      if (q.includes('hike') || q.includes('price') || q.includes('badha') || q.includes('increase')) {
        const hikes = list.filter(s => s.previous_amount && s.amount > s.previous_amount * 1.05);
        if (hikes.length > 0) {
          const details = hikes.map(h => `${h.vendor_name} (+${Math.round(((h.amount - h.previous_amount) / h.previous_amount) * 100)}%)`).join(', ');
          return res.json({ reply: `📈 In vendors ke prices badh gaye hain: ${details}. Aap inhe negotiate kar sakte hain.` });
        }
        return res.json({ reply: "✅ Abhi kisi vendor ne apna price nahi badhaya hai." });
      }

      // --- FALLBACK (Agar kuch samajh na aaye) ---
      return res.json({ reply: "🤖 Main aapka AI CFO hoon. Main aapse in cheezon ke baare mein baat kar sakta hoon:\n\n• Total kharcha (Total spend)\n• Sabse mehnga vendor (Highest cost)\n• Kisi bhi vendor ka bill (e.g., 'AWS ka kitna bill hai?')\n• Department ka kharcha\n• Duplicate subscriptions\n• GST ITC Loss\n• Aane wale renewals\n• Waste seats\n• Price hikes\n\nAap inme se kuch bhi poochh sakte hain." });

    } catch (err) {
      res.status(500).json({ error: 'Assistant error: ' + err.message });
    }
  });

  // Audit Logs Route
  app.get('/api/audit/logs', authenticateUser, async (req, res) => {
    try {
      const { data, error } = await supabaseAdmin
        .from('audit_log')
        .select('*')
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: false })
        .limit(20);
      
      if (error) throw error;
      res.json(data || []);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}
