# Special cases

Read only the part that fits.

## The month has no sales

Check `data_from` and `data_to` in the result, and tell the user which dates are covered. Offer the latest full month instead. Don't write a review of an empty month.

## The month is not over

Say so in the headline, with the last day that has orders (`data_to`), such as "December so far, up to the 27th". Don't compare it with a full month. If the user wants a comparison, call `get_sales_summary` again for the same days of the month before.

## There is no month before, or no month a year ago

Leave that comparison out, and say in a few words that the data starts on `data_from`. A month that is missing from the rows between two others had no sales.

## The app shows no charts

The tools return the same numbers as text. Then add one small table to the summary: the top five products with their revenue.

## The user wants more than one month

Do the review for the latest month, and use the first chart to describe the others in one sentence each.
